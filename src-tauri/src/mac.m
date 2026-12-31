#import <Cocoa/Cocoa.h>
NSRect ys_visible_frame(NSRect frame, NSRect area) {
    if (NSIsEmptyRect(area) || NSIsEmptyRect(frame) || NSContainsRect(area, frame)) return frame;
    const CGFloat w = MIN(NSWidth(frame), NSWidth(area));
    const CGFloat h = MIN(NSHeight(frame), NSHeight(area));
    const CGFloat left = MAX(NSMinX(area), MIN(NSMinX(frame), NSMaxX(area) - w));
    const CGFloat top = MIN(NSMaxY(area), MAX(NSMaxY(frame), NSMinY(area) + h));
    return NSMakeRect(left, top - h, w, h);
}

@implementation NSWindow (StudioWorkspace)
- (void)ys_fitToDisplay:(NSNotification *)notification {
    if ((self.styleMask & NSWindowStyleMaskFullScreen) || self.inLiveResize || self.isMiniaturized) return;
    NSScreen *screen = self.screen ?: NSScreen.mainScreen;
    if (!screen) return;
    NSRect frame = self.frame;
    NSRect next = ys_visible_frame(frame, screen.visibleFrame);
    if (!NSEqualRects(frame, next)) [self setFrame:next display:YES animate:NO];
}
@end

#ifdef STUDIO_QA
static bool qaIsolated = true;
bool ys_qa_background(void *handle) {
    NSWindow *w=(__bridge NSWindow *)handle;
    BOOL intersects=NO;
    for (NSScreen *screen in NSScreen.screens) {
        if (NSIntersectsRect(screen.frame,w.frame)) intersects=YES;
    }
    BOOL isolated=w.alphaValue==0 && !intersects && w.ignoresMouseEvents && !w.isKeyWindow && !NSApp.isActive;
    if (!isolated) NSLog(@"격리 확인 · 투명도 %.2f · 화면 교차 %d · 포인터 차단 %d · 포커스 %d · 활성 %d · 레벨 %ld",w.alphaValue,intersects,w.ignoresMouseEvents,w.isKeyWindow,NSApp.isActive,(long)w.level);
    qaIsolated=qaIsolated && isolated;
    return qaIsolated;
}
void ys_qa_place(NSWindow *window) {
    window.alphaValue=0;
    window.ignoresMouseEvents=YES;
    // AppKit constrains windows with title bars to a connected display.
    if (window.styleMask & NSWindowStyleMaskTitled) {
        window.styleMask = NSWindowStyleMaskBorderless;
    }
    window.hasShadow=NO;
    window.animationBehavior=NSWindowAnimationBehaviorNone;
    window.excludedFromWindowsMenu=YES;
    window.hidesOnDeactivate=NO;
    window.level=CGWindowLevelForKey(kCGDesktopWindowLevelKey)-1;
    CGFloat origin=0;
    for (NSScreen *screen in NSScreen.screens) origin=MIN(origin,NSMinX(screen.frame));
    [window setFrameOrigin:NSMakePoint(origin-12000,120)];
    [window orderBack:nil];
    [window setFrameOrigin:NSMakePoint(origin-12000,120)];
    NSLog(@"검증 격리 %d · %@",ys_qa_background((__bridge void *)window),NSStringFromRect(window.frame));
}
#endif
void ys_fit_workspace(void *handle) {
    NSWindow *window = (__bridge NSWindow *)handle;
#ifdef STUDIO_QA
    ys_qa_place(window);
    return;
#endif
    [window ys_fitToDisplay:nil];
    // The selector observer is weak. Don't resize on normal moves or drags.
    [NSNotificationCenter.defaultCenter addObserver:window
        selector:@selector(ys_fitToDisplay:)
        name:NSApplicationDidChangeScreenParametersNotification object:nil];
}
#import <ImageIO/ImageIO.h>
#import <AVFoundation/AVFoundation.h>

// Decode only a screen-sized thumbnail. No media copies are written.
static AVURLAsset *localMedia(NSURL *url) {
    return [AVURLAsset URLAssetWithURL:url options:@{AVURLAssetReferenceRestrictionsKey:@(AVAssetReferenceRestrictionForbidAll)}];
}
static CGImageRef copyPoster(NSURL *url, int side, int frameIndex) {
    AVURLAsset *asset = localMedia(url);
    double span = CMTimeGetSeconds(asset.duration);
    if (!isfinite(span) || span <= 0) return NULL;
    AVAssetImageGenerator *poster = [AVAssetImageGenerator assetImageGeneratorWithAsset:asset];
    poster.maximumSize = CGSizeMake(side, side);
    poster.appliesPreferredTrackTransform = YES;
    CMTime requested = CMTimeMakeWithSeconds(span * 0.32, 600);
    if (frameIndex >= 0) {
        requested = CMTimeMake(frameIndex, 24);
        poster.requestedTimeToleranceBefore = kCMTimeZero;
        poster.requestedTimeToleranceAfter = kCMTimeZero;
    }
    dispatch_semaphore_t ready = dispatch_semaphore_create(0);
    __block id frame;
    [poster generateCGImageAsynchronouslyForTime:requested
                                  completionHandler:^(CGImageRef image, CMTime time, NSError *error) {
        if (image && !error && (frameIndex < 0 || CMTimeCompare(time,requested) == 0))
            frame = (__bridge id)image;
        dispatch_semaphore_signal(ready);
    }];
    if (dispatch_semaphore_wait(ready, dispatch_time(DISPATCH_TIME_NOW, 3*NSEC_PER_SEC))) {
        [poster cancelAllCGImageGeneration];
        return NULL;
    }
    return frame ? CGImageRetain((__bridge CGImageRef)frame) : NULL;
}
uint8_t *ys_preview(const char *path, int side, bool video, int frameIndex, size_t *size) {
    @autoreleasepool {
        NSURL *url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:path]];
        CGImageRef image = NULL;
        if (video) {
            image = copyPoster(url, side, frameIndex);
        } else {
            CGImageSourceRef src = CGImageSourceCreateWithURL((__bridge CFURLRef)url, NULL);
            if (!src) return NULL;
            NSDictionary *options = @{(id)kCGImageSourceCreateThumbnailFromImageAlways:@YES,
                (id)kCGImageSourceCreateThumbnailWithTransform:@YES,
                (id)kCGImageSourceThumbnailMaxPixelSize:@(side)};
            image = CGImageSourceCreateThumbnailAtIndex(src, 0, (__bridge CFDictionaryRef)options);
            CFRelease(src);
        }
        if (!image) return NULL;
        NSMutableData *buffer = [NSMutableData data];
        CGImageDestinationRef dest = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)buffer,
            CFSTR("public.jpeg"), 1, NULL);
        if (!dest) { CGImageRelease(image); return NULL; }
        CGImageDestinationAddImage(dest, image, (__bridge CFDictionaryRef)@{(id)kCGImageDestinationLossyCompressionQuality:@0.83});
        CGImageRelease(image);
        bool ok = CGImageDestinationFinalize(dest);
        CFRelease(dest);
        if (!ok || buffer.length > 4*1024*1024) return NULL;
        uint8_t *bytes = malloc(buffer.length);
        if (bytes) { memcpy(bytes,buffer.bytes,buffer.length); *size=buffer.length; }
        return bytes;
    }
}
void ys_media_info(const char *path, bool isImage, int *w, int *h, double *seconds) {
    @autoreleasepool {
        NSURL *url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:path]];
        if (isImage) {
            CGImageSourceRef src = CGImageSourceCreateWithURL((__bridge CFURLRef)url, NULL);
            if (!src) return;
            NSDictionary *info = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(src,0,NULL));
            *w = [info[(id)kCGImagePropertyPixelWidth] intValue];
            *h = [info[(id)kCGImagePropertyPixelHeight] intValue];
            CFRelease(src);
        } else {
            AVURLAsset *asset = localMedia(url);
            double d = CMTimeGetSeconds(asset.duration);
            if (isfinite(d) && d>0) *seconds = d;
            if (!isfinite(d) || d <= 0) return;
            dispatch_semaphore_t ready = dispatch_semaphore_create(0);
            __block CGSize size = CGSizeZero;
            [asset loadTracksWithMediaType:AVMediaTypeVideo completionHandler:^(NSArray<AVAssetTrack *> *tracks, NSError *error) {
                AVAssetTrack *track = tracks.firstObject;
                if (track && !error) size = CGSizeApplyAffineTransform(track.naturalSize,track.preferredTransform);
                dispatch_semaphore_signal(ready);
            }];
            if (!dispatch_semaphore_wait(ready, dispatch_time(DISPATCH_TIME_NOW, 2*NSEC_PER_SEC))) {
                *w = fabs(size.width); *h = fabs(size.height);
            }
        }
    }
}
// The secure field lives only in AppKit. No key travels through the webview.
typedef bool (*YSStore)(const char *, const char *);
int ys_key_dialog(const char *account, const char *provider, bool remove, YSStore save) {
    @autoreleasepool {
        NSAlert *alert = [NSAlert new];
        NSString *name = [NSString stringWithUTF8String:provider];
        alert.messageText = [NSString stringWithFormat:@"%@ API 키 %@", name, remove ? @"제거" : @"저장"];
        alert.informativeText = remove ? @"현재 작업 공간에 저장된 키를 키체인에서 제거할까요?" :
            @"현재 작업 공간에서만 사용합니다. 키는 이 Mac의 키체인에 저장됩니다.";
        NSSecureTextField *field = nil;
        if (!remove) {
            field = [[NSSecureTextField alloc] initWithFrame:NSMakeRect(0,0,336,28)];
            field.placeholderString = @"API 키";
            alert.accessoryView = field;
        }
        [alert addButtonWithTitle:remove ? @"제거" : @"키체인에 저장"];
        [alert addButtonWithTitle:@"취소"];
        if (field) alert.window.initialFirstResponder = field;
        if ([alert runModal] != NSAlertFirstButtonReturn) return 0;
        bool ok = save(account, remove ? NULL : field.stringValue.UTF8String);
        if (field) field.stringValue = @"";
        return ok ? 1 : -1;
    }
}

#ifdef STUDIO_QA
#import <WebKit/WebKit.h>
void ys_snapshot(void *handle, const char *path) {
    WKWebView *view = (__bridge WKWebView *)handle;
    NSString *destination = [NSString stringWithUTF8String:path];
    WKSnapshotConfiguration *cfg = [WKSnapshotConfiguration new];
    cfg.afterScreenUpdates = YES;
    ys_qa_background((__bridge void *)view.window);
    NSLog(@"창 %@ 레이아웃 %@ 웹뷰 %@ 표시 %@", NSStringFromRect(view.window.frame), NSStringFromRect(view.window.contentLayoutRect), NSStringFromRect(view.bounds), NSStringFromRect(view.visibleRect));
    cfg.rect = NSMakeRect(0, 0, view.window.contentLayoutRect.size.width, view.window.contentLayoutRect.size.height);
    cfg.snapshotWidth = @(cfg.rect.size.width / view.window.backingScaleFactor);
    [view takeSnapshotWithConfiguration:cfg completionHandler:^(NSImage *image, NSError *error) {
        if (!image || error) { NSLog(@"검증 화면을 가져오지 못했습니다."); return; }
        CGImageRef frame = [image CGImageForProposedRect:NULL context:nil hints:nil];
        if (!frame) return;
        NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithCGImage:frame];
        NSData *data = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        [data writeToFile:destination atomically:YES];
    }];
}
#endif
