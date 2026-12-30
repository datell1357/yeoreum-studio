#import <Cocoa/Cocoa.h>

extern void ys_quick_event(const char *owner, const char *payload);

typedef void (*VoiceSink)(uint64_t, int32_t, const char *, float);
extern void ys_dictate(uint64_t id, VoiceSink sink);
extern void ys_end_dictation(uint64_t id, bool cancel);
static uint64_t nextVoice = UINT64_C(1) << 63;
static void voiceEvent(uint64_t id, int32_t kind, const char *text, float level);

@interface StudioQuickPanel : NSPanel <NSTextViewDelegate>
@property(copy) NSString *owner, *token, *context, *choice;
@property(strong) NSTextView *editor, *reply;
@property(strong) NSTextField *heading, *hint, *status;
@property(strong) NSButton *send, *model, *mic;
@property uint64_t voice;
@property NSRange insertion;
@property(copy) NSArray<NSString *> *voiceTarget;
@property(copy) NSString *voiceDraft;
@property(copy) NSString *lastStatus;
@property(strong) NSMutableDictionary<NSString *, NSString *> *drafts;
@property BOOL ready, waiting, submitting;
- (void)cancelVoice;
@end

static StudioQuickPanel *panel;
static NSColor *rgb(int hex) {
    return [NSColor colorWithSRGBRed:((hex >> 16) & 255) / 255.
        green:((hex >> 8) & 255) / 255. blue:(hex & 255) / 255. alpha:1];
}
static NSTextField *label(NSView *parent, NSRect frame, CGFloat size, int color) {
    NSTextField *item = [NSTextField labelWithString:@""];
    item.frame = frame;
    item.font = [NSFont systemFontOfSize:size weight:NSFontWeightMedium];
    item.textColor = rgb(color);
    item.lineBreakMode = NSLineBreakByTruncatingTail;
    [parent addSubview:item];
    return item;
}
static NSTextView *area(NSView *parent, NSRect frame, NSString *name, BOOL edit) {
    NSScrollView *scroll = [[NSScrollView alloc] initWithFrame:frame];
    scroll.drawsBackground = NO;
    scroll.hasVerticalScroller = YES;
    scroll.scrollerStyle = NSScrollerStyleOverlay;
    NSTextView *text = [[NSTextView alloc] initWithFrame:NSMakeRect(0,0,frame.size.width,frame.size.height)];
    text.drawsBackground = NO;
    text.richText = NO;
    text.editable = edit;
    text.allowsUndo = edit;
    text.automaticQuoteSubstitutionEnabled = NO;
    text.automaticDashSubstitutionEnabled = NO;
    text.font = [NSFont systemFontOfSize:edit ? 15 : 14];
    text.textColor = rgb(edit ? 0xf5f6f8 : 0xc4c9cf);
    text.insertionPointColor = rgb(0xf5c443);
    text.verticallyResizable = YES;
    text.horizontallyResizable = NO;
    text.autoresizingMask = NSViewWidthSizable;
    text.textContainer.widthTracksTextView = YES;
    text.textContainer.lineFragmentPadding = 0;
    text.accessibilityLabel = name;
    scroll.documentView = text;
    [parent addSubview:scroll];
    return text;
}
@implementation StudioQuickPanel
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)canBecomeMainWindow { return NO; }
- (NSButton *)icon:(NSString *)symbol title:(NSString *)title x:(CGFloat)x y:(CGFloat)y action:(SEL)action {
    NSImage *img = [NSImage imageWithSystemSymbolName:symbol accessibilityDescription:title];
    NSButton *button = [NSButton buttonWithImage:img target:self action:action];
    button.bordered = NO;
    button.frame = NSMakeRect(x,y,30,30);
    button.contentTintColor = rgb(0xcbd0d6);
    button.toolTip = title;
    button.accessibilityLabel = title;
    [self.contentView addSubview:button];
    return button;
}
- (instancetype)init {
    self = [super initWithContentRect:NSMakeRect(0,0,428,310)
        styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
        backing:NSBackingStoreBuffered defer:NO];
    if (!self) return nil;
    self.title = @"여름스튜디오 빠른 채팅";
    self.releasedWhenClosed = NO;
    self.hidesOnDeactivate = YES;
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(dismiss:)
        name:NSApplicationDidResignActiveNotification object:NSApp];
    NSNotificationCenter *workspace = NSWorkspace.sharedWorkspace.notificationCenter;
    [workspace addObserver:self selector:@selector(dismiss:)
        name:NSWorkspaceActiveSpaceDidChangeNotification object:nil];
    [workspace addObserver:self selector:@selector(activeApplicationChanged:)
        name:NSWorkspaceDidActivateApplicationNotification object:nil];
    self.opaque = NO;
    self.backgroundColor = NSColor.clearColor;
    self.hasShadow = YES;
    self.level = NSFloatingWindowLevel;
    self.collectionBehavior = NSWindowCollectionBehaviorMoveToActiveSpace |
        NSWindowCollectionBehaviorFullScreenAuxiliary | NSWindowCollectionBehaviorTransient;
    self.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
    self.drafts = [NSMutableDictionary dictionary];
    NSView *root = self.contentView;
    root.wantsLayer = YES;
    root.layer.cornerRadius = 18;
    root.layer.masksToBounds = YES;
    root.layer.backgroundColor = rgb(0x0d1014).CGColor;
    root.layer.borderColor = rgb(0x30353a).CGColor;
    root.layer.borderWidth = 1;
    NSTextField *brand = label(root,NSMakeRect(19,270,94,22),15,0xf6f8fa);
    brand.font = [NSFont boldSystemFontOfSize:15];
    brand.stringValue = @"여름스튜디오";
    self.heading = label(root,NSMakeRect(120,272,214,18),13,0xadb3bb);
    [self icon:@"arrow.up.left.and.arrow.down.right" title:@"전체 대화" x:346 y:266 action:@selector(expand:)];
    [self icon:@"xmark" title:@"빠른 채팅 닫기" x:382 y:266 action:@selector(dismiss:)];
    self.reply = area(root,NSMakeRect(20,158,388,97),@"최근 대화",NO);
    self.status = label(root,NSMakeRect(20,136,390,18),12,0xabb4bf);
    NSView *box = [[NSView alloc] initWithFrame:NSMakeRect(12,12,404,118)];
    box.wantsLayer = YES;
    box.layer.backgroundColor = rgb(0x1a1e23).CGColor;
    box.layer.cornerRadius = 13;
    box.layer.borderWidth = 1;
    box.layer.borderColor = rgb(0x343a41).CGColor;
    [root addSubview:box];
    self.hint = label(box,NSMakeRect(14,85,300,21),15,0x969da6);
    self.hint.stringValue = @"무엇을 만들까요?";
    self.editor = area(box,NSMakeRect(15,46,374,59),@"빠른 채팅 입력",YES);
    self.editor.delegate = self;
    self.model = [NSButton buttonWithTitle:@"" target:self action:@selector(expand:)];
    self.model.frame = NSMakeRect(13,9,302,27);
    self.model.bordered = NO;
    self.model.font = [NSFont systemFontOfSize:13 weight:NSFontWeightMedium];
    self.model.contentTintColor = rgb(0xb8c0c9);
    self.model.alignment = NSTextAlignmentLeft;
    self.model.toolTip = @"채팅 모델";
    [box addSubview:self.model];
    self.mic = [self icon:@"mic" title:@"음성 입력" x:339 y:21 action:@selector(dictate:)];
    self.send = [self icon:@"arrow.up" title:@"빠른 채팅 보내기" x:376 y:21 action:@selector(submit:)];
    self.send.wantsLayer = YES;
    self.send.layer.cornerRadius = 15;
    self.send.contentTintColor = rgb(0x07110b);
    return self;
}
- (void)event:(NSString *)op {
    NSDictionary *body = @{@"op":op, @"token":self.token, @"context":self.context ?: @"",
        @"choice":self.choice ?: @"", @"text":[op isEqual:@"send"] ? self.editor.string : @""};
    NSData *data = [NSJSONSerialization dataWithJSONObject:body options:0 error:nil];
    if (data) ys_quick_event(self.owner.UTF8String,
        [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding].UTF8String);
}
// Use the same session gate for workspace updates and for dictation.
- (BOOL)sessionVisible { return self.visible; }
- (NSArray<NSString *> *)currentVoiceTarget {
    if (!self.sessionVisible || !self.owner.length || !self.token.length ||
        !self.context.length || !self.ready ||
        self.waiting || self.submitting || self.editor.hasMarkedText) return nil;
    return @[self.owner, self.token, self.context, self.choice, self.model.title];
}
- (BOOL)voiceMatches {
    return [self.voiceTarget isEqual:self.currentVoiceTarget] &&
        [self.voiceDraft isEqualToString:self.editor.string] &&
        self.editor.selectedRanges.count == 1 && NSEqualRanges(self.insertion, self.editor.selectedRange);
}
- (void)refresh {
    // A transient busy state or model change invalidates this recording even
    // if the workspace goes back to its previous state before recognition ends.
    if (self.voice && !self.voiceMatches) { [self cancelVoice]; return; }
    NSUInteger length = self.editor.string.length;
    BOOL content = [self.editor.string stringByTrimmingCharactersInSet:
        NSCharacterSet.whitespaceAndNewlineCharacterSet].length > 0;
    self.hint.hidden = length > 0;
    self.mic.enabled = self.currentVoiceTarget != nil && length <= 2800;
    self.send.enabled = !self.voice && self.ready && !self.waiting && !self.submitting && content && length <= 2800;
    self.send.layer.backgroundColor = rgb(self.send.enabled ? 0xf5c443 : 0x656d75).CGColor;
    if (length > 2800) self.status.stringValue = @"최대 2,800자";
    else if ([self.status.stringValue isEqual:@"최대 2,800자"]) self.status.stringValue = @"";
}
- (void)textDidChange:(NSNotification *)note { [self refresh]; }
- (void)textViewDidChangeSelection:(NSNotification *)note {
    if (self.voice && !self.voiceMatches) [self cancelVoice];
}
- (BOOL)textView:(NSTextView *)view doCommandBySelector:(SEL)command {
    if (view.hasMarkedText) return NO;
    if (command == @selector(cancelOperation:)) {
        if (self.voice) [self cancelVoice];
        else [self dismiss:nil];
        return YES;
    }
    if (command != @selector(insertNewline:)) return NO;
    if (NSEvent.modifierFlags & NSEventModifierFlagShift) return NO;
    [self submit:nil];
    return YES;
}
- (void)finishVoice {
    self.voice = 0;
    self.voiceTarget = nil;
    self.voiceDraft = nil;
    self.insertion = NSMakeRange(NSNotFound, 0);
    self.mic.image = [NSImage imageWithSystemSymbolName:@"mic" accessibilityDescription:@"음성 입력"];
    self.mic.accessibilityLabel = self.mic.toolTip = @"음성 입력";
    self.editor.editable = !self.submitting;
    self.status.stringValue = self.lastStatus ?: @"";
    [self refresh];
}
- (void)cancelVoice {
    uint64_t voice = self.voice;
    if (!voice) return;
    [self finishVoice];
    ys_end_dictation(voice, true);
}
- (void)dictate:(id)sender {
    if (self.voice) {
        if (self.voiceMatches) ys_end_dictation(self.voice, false);
        else [self cancelVoice];
        return;
    }
    NSArray *target = self.currentVoiceTarget;
    NSRange range = self.editor.selectedRange;
    NSUInteger length = self.editor.string.length;
    if (!target || !self.mic.enabled || length > 2800 || self.editor.selectedRanges.count != 1 ||
        range.location > length || range.length > length - range.location) return;
    self.voiceTarget = target;
    self.voiceDraft = self.editor.string;
    self.insertion = range;
    self.lastStatus = self.status.stringValue;
    self.editor.editable = NO;
    self.voice = ++nextVoice;
    self.status.stringValue = @"준비 중…";
    self.mic.image = [NSImage imageWithSystemSymbolName:@"checkmark" accessibilityDescription:@"음성 입력 확인"];
    self.mic.accessibilityLabel = self.mic.toolTip = @"말 마치고 입력 · Esc 취소";
    [self refresh];
#ifndef STUDIO_QA
    if (self.voice) ys_dictate(self.voice,voiceEvent);
#endif
}
- (void)sendEvent:(NSEvent *)event {
    if (event.type == NSEventTypeKeyDown && event.keyCode == 49 &&
        (event.modifierFlags & (NSEventModifierFlagOption | NSEventModifierFlagCommand | NSEventModifierFlagControl | NSEventModifierFlagShift)) == NSEventModifierFlagOption &&
        !self.editor.hasMarkedText) {
        if (!event.isARepeat) [self dictate:nil];
        return;
    }
    if (event.type == NSEventTypeKeyDown && self.voice) {
        if (event.keyCode == 53) { [self cancelVoice]; return; }
        if (event.keyCode == 36 || event.keyCode == 76) { [self dictate:nil]; return; }
    }
    [super sendEvent:event];
}
- (void)submit:(id)sender {
    if (!self.send.enabled || self.editor.hasMarkedText) return;
    self.submitting = YES;
    self.editor.editable = NO;
    [self refresh];
    [self event:@"send"];
}
- (void)expand:(id)sender {
    [self cancelVoice];
    [self event:sender == self.model ? @"model" : @"expand"];
}
- (void)saveDraft {
    if (!self.context.length) return;
    if (self.editor.string.length) self.drafts[self.context] = [self.editor.string copy];
    else [self.drafts removeObjectForKey:self.context];
}
- (void)activeApplicationChanged:(NSNotification *)note {
    NSRunningApplication *app = note.userInfo[NSWorkspaceApplicationKey];
    if (app && app.processIdentifier != NSProcessInfo.processInfo.processIdentifier) [self dismiss:nil];
}
- (void)dismiss:(id)sender {
    if (!self.token) return;
    [self cancelVoice];
    [self saveDraft];
    [self event:@"close"];
    self.token = nil;
    [self orderOut:nil];
}
- (void)resignKeyWindow {
    [super resignKeyWindow];
    [self dismiss:nil];
}
- (void)bind:(NSString *)context {
    if ([self.context isEqual:context]) return;
    [self cancelVoice];
    [self saveDraft];
    NSString *early = self.context ? @"" : [self.editor.string copy];
    self.context = context;
    [self.editor.undoManager removeAllActions];
    self.editor.string = early.length ? early : (self.drafts[context] ?: @"");
    self.editor.selectedRange = NSMakeRange(self.editor.string.length, 0);
}
@end

// Swift invokes this only on the main queue. The preview never mutates a draft.
static void voiceEvent(uint64_t id, int32_t kind, const char *text, float level) {
    (void)level;
    if (!id || panel.voice != id || kind == 2) return;
    if (!panel.voiceMatches) { [panel cancelVoice]; return; }
    NSString *phrase = text ? [NSString stringWithUTF8String:text] : nil;
    if (kind == 0 || kind == 1) {
        panel.status.stringValue = kind == 0 ? @"말이 끝나면 입력 · Esc 취소" : (phrase ?: @"");
        return;
    }
    // Consume this id before AppKit editing callbacks or a synchronous ack.
    NSArray *target = panel.voiceTarget;
    NSString *draft = panel.voiceDraft;
    NSRange r = panel.insertion;
    [panel finishVoice];
    if (kind == 4) { panel.status.stringValue = phrase ?: @""; return; }
    if (kind != 3 || r.location > draft.length || r.length > draft.length - r.location) return;
    NSCharacterSet *space = NSCharacterSet.whitespaceAndNewlineCharacterSet;
    phrase = [phrase stringByTrimmingCharactersInSet:space];
    if (!phrase.length || ![target isEqual:panel.currentVoiceTarget] ||
        ![draft isEqualToString:panel.editor.string] || !NSEqualRanges(r, panel.editor.selectedRange)) return;
    if (r.location && ![space characterIsMember:[draft characterAtIndex:r.location - 1]])
        phrase = [@" " stringByAppendingString:phrase];
    if (NSMaxRange(r) < draft.length && ![space characterIsMember:[draft characterAtIndex:NSMaxRange(r)]])
        phrase = [phrase stringByAppendingString:@" "];
    if (draft.length - r.length + phrase.length > 2800) { panel.status.stringValue = @"최대 2,800자"; return; }
    [panel.editor insertText:phrase replacementRange:r];
    [panel refresh];
    panel.status.stringValue = @"입력한 내용을 확인한 뒤 보내세요.";
}
void ys_quick_toggle(const char *owner, const char *token) {
    if (panel.visible) { [panel dismiss:nil]; return; }
    if (!panel) panel = [StudioQuickPanel new];
    [panel cancelVoice];
    panel.owner = [NSString stringWithUTF8String:owner];
    panel.token = [NSString stringWithUTF8String:token];
    panel.context = nil;
    panel.choice = nil;
    panel.heading.stringValue = @"에이전트 채팅";
    panel.model.title = @"모델 확인 중";
    panel.status.stringValue = @"";
    panel.reply.string = @"";
    panel.editor.string = @"";
    panel.ready = panel.waiting = panel.submitting = NO;
    panel.editor.editable = YES;
    [panel refresh];
#ifdef STUDIO_QA
    extern void ys_qa_place(NSWindow *);
    ys_qa_place(panel);
#else
    NSPoint cursor = NSEvent.mouseLocation;
    NSScreen *screen = NSScreen.mainScreen;
    for (NSScreen *s in NSScreen.screens) if (NSPointInRect(cursor, s.frame)) screen = s;
    NSRect f = screen.visibleFrame;
    CGFloat x = MIN(NSMaxX(f) - panel.frame.size.width - 8,
        MAX(NSMinX(f) + 8, cursor.x - panel.frame.size.width / 2));
    [panel setFrameTopLeftPoint:NSMakePoint(x,NSMaxY(f)-6)];
    [panel makeKeyAndOrderFront:nil];
#endif
    [panel makeFirstResponder:panel.editor];
    [panel event:@"open"];
}

// The native panel accepts state only from the workspace that opened it.
bool ys_quick_update(const char *owner, const char *payload) {
    if (!panel.sessionVisible || ![panel.owner isEqual:[NSString stringWithUTF8String:owner]]) return false;
    NSData *data = [NSData dataWithBytes:payload length:strlen(payload)];
    NSDictionary *s = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    if (![s isKindOfClass:NSDictionary.class] || ![s[@"token"] isEqual:panel.token]) return false;
    if ([s[@"reveal"] boolValue]) { [panel dismiss:nil]; return true; }
    if ([s[@"ack"] boolValue]) {
        if (!panel.submitting) return false;
        if ([s[@"accepted"] boolValue]) {
            panel.editor.string = @"";
            [panel saveDraft];
        }
        if ([s[@"accepted"] boolValue]) panel.waiting = YES;
        panel.submitting = NO;
        panel.editor.editable = YES;
        [panel makeFirstResponder:panel.editor];
    } else {
        [panel bind:s[@"context"]];
        panel.ready = [s[@"ready"] boolValue];
        panel.waiting = [s[@"busy"] boolValue];
        panel.heading.stringValue = s[@"title"] ?: @"";
        panel.choice = s[@"choice"] ?: @"";
        panel.model.title = s[@"model"] ?: @"";
        panel.reply.string = s[@"reply"] ?: @"";
    }
    if (panel.voice) panel.lastStatus = s[@"status"] ?: @"";
    else panel.status.stringValue = s[@"status"] ?: @"";
    [panel refresh];
    return false;
}
#ifdef STUDIO_QA
#import <Speech/Speech.h>
// Exercise AppKit and both native/webview callbacks. The test binary never starts a microphone here.
int32_t ys_quick_verify(int32_t mode) {
    if (mode == 3) {
        // No permission request and no audio capture.
        SFSpeechRecognizer * recognizer = [[SFSpeechRecognizer alloc] initWithLocale:[NSLocale localeWithLocaleIdentifier:@"ko-KR"]];
        return (recognizer != nil) | (recognizer.supportsOnDeviceRecognition ? 2 : 0)
            | (SFSpeechRecognizer.authorizationStatus == SFSpeechRecognizerAuthorizationStatusAuthorized ? 4 : 0);
    }
    if (!panel || !panel.visible || !panel.ready || !panel.mic.enabled || !panel.context.length ||
        !panel.heading.stringValue.length || !NSEqualSizes(panel.frame.size, NSMakeSize(428,310))) return 0;
    if (mode == 0) return 1;
    if (mode == 1) {
        panel.editor.string = @"/렌즈";
        panel.editor.selectedRange = NSMakeRange(panel.editor.string.length,0);
        NSEvent *key = [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint
            modifierFlags:NSEventModifierFlagOption timestamp:0 windowNumber:panel.windowNumber
            context:nil characters:@" " charactersIgnoringModifiers:@" " isARepeat:NO keyCode:49];
        [panel sendEvent:key];
        uint64_t id = panel.voice;
        if (!id) return -1;
        voiceEvent(id,1,"50",0);
        if (![panel.editor.string isEqualToString:@"/렌즈"] || panel.send.enabled) return -2;
        voiceEvent(id,3,"50밀리",0);
        voiceEvent(id,3,"잘못된 중복",0);
        if (![panel.editor.string isEqualToString:@"/렌즈 50밀리"] || !panel.send.enabled || panel.submitting) return -3;
        return 1;
    }
    if (mode == 2 && [panel.editor.string isEqualToString:@"/렌즈 50밀리"]) {
        [panel.send performClick:nil];
        // AppKit can service the acknowledgement inside performClick.
        return panel.submitting || panel.waiting || !panel.token ? 1 : -4;
    }
    return -5;
}
#endif
