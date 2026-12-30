#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreText/CoreText.h>
#import <ImageIO/ImageIO.h>

// Offscreen text layout uses the system font cascade. One raster per distinct cue,
// no WebView snapshot, no web font, no file or filter syntax in the text.
static CTLineRef captionLine(NSString *text, CGFloat size, BOOL main, BOOL border) {
    CTFontRef font = CTFontCreateWithName(CFSTR("AppleSDGothicNeo-Bold"), size, NULL);
    CGColorRef ink = CGColorCreateGenericGray(main ? 1 : .98, 1);
    CGColorRef outline = CGColorCreateGenericGray(.025, .9);
    NSDictionary *style = @{
        (__bridge NSString *)kCTFontAttributeName: (__bridge id)font,
        (__bridge NSString *)kCTForegroundColorAttributeName: (__bridge id)ink,
        (__bridge NSString *)kCTStrokeColorAttributeName: (__bridge id)outline,
        (__bridge NSString *)kCTStrokeWidthAttributeName: border ? @(8.0) : @(0),
    };
    NSAttributedString *s = [[NSAttributedString alloc] initWithString:text attributes:style];
    CTLineRef line = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)s);
    CFRelease(font);
    CGColorRelease(ink);
    CGColorRelease(outline);
    return line;
}

int ys_caption(const char *destination, int width, int height, const char *ko, const char *en, const char *ja) {
    @autoreleasepool {
        if (width < 240 || height < 240 || width > 1920 || height > 1920) return 0;
        CGColorSpaceRef rgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGContextRef ctx = CGBitmapContextCreate(NULL, width, height, 8, 0, rgb, (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
        CGColorSpaceRelease(rgb);
        if (!ctx) return 0;
        BOOL tall = height > width;
        CGFloat base = MIN(width,height);
        CGFloat bottom = height * (tall ? 0.25 : 0.085);
        CGFloat maxWidth = width * (tall ? 0.80 : 0.86);
        CGColorRef shadow = CGColorCreateGenericGray(0, .92);
        CGContextSetShadowWithColor(ctx, CGSizeMake(0, -base * .002), base * .006, shadow);
        CGColorRelease(shadow);
        const char *texts[] = {ko,en,ja};
        for (int i = 2; i >= 0; i--) {
            if (!texts[i][0]) continue;
            NSArray<NSString *> *lines = [[NSString stringWithUTF8String:texts[i]] componentsSeparatedByString:@"\n"];
            CGFloat size = base * (i == 0 ? .057 : .044);
            CGFloat widest = 0;
            for (NSString *text in lines) {
                CTLineRef line = captionLine(text, size, i == 0, YES);
                CGFloat advance = CTLineGetTypographicBounds(line, NULL, NULL, NULL);
                widest = MAX(widest, advance);
                CFRelease(line);
            }
            if (widest > maxWidth) size *= maxWidth / widest;
            if (size < base * .024) {
                CGContextRelease(ctx);
                return -1;
            }
            // Core Graphics builds from the bottom up. Keep one size per language.
            for (NSString *text in lines.reverseObjectEnumerator) {
                CTLineRef line = captionLine(text, size, i == 0, YES);
                CGFloat ascent, descent;
                CGFloat advance = CTLineGetTypographicBounds(line, &ascent, &descent, NULL);
                if (bottom + descent + ascent > height * .95) {
                    CFRelease(line);
                    CGContextRelease(ctx);
                    return -1;
                }
                CGContextSetTextPosition(ctx, (width - advance) / 2, bottom + descent);
                CTLineDraw(line, ctx);
                CFRelease(line);
                // Preserve thin Korean and Japanese counters when viewed at phone size.
                CGContextSaveGState(ctx);
                CGContextSetShadowWithColor(ctx, CGSizeZero, 0, NULL);
                line = captionLine(text, size, i == 0, NO);
                CGContextSetTextPosition(ctx, (width - advance) / 2, bottom + descent);
                CTLineDraw(line, ctx);
                CFRelease(line);
                CGContextRestoreGState(ctx);
                bottom += ascent + descent + base * .012;
            }
        }
        CGImageRef image = CGBitmapContextCreateImage(ctx);
        CGContextRelease(ctx);
        if (!image) return 0;
        NSURL *url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:destination]];
        CGImageDestinationRef file = CGImageDestinationCreateWithURL((__bridge CFURLRef)url,CFSTR("public.png"),1,NULL);
        if (file) CGImageDestinationAddImage(file,image,NULL);
        BOOL ok = file && CGImageDestinationFinalize(file);
        if (file) CFRelease(file);
        CGImageRelease(image);
        return ok ? 1 : 0;
    }
}
