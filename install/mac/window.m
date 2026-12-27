// The program inside Curve Window.app. It shows Curve's page in a window of its own that stays above Live.
// It is opened with a link such as curve-window://open?port=3360 and only ever loads that port on this Mac.
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

static const NSInteger FIRST_PORT = 3360, LAST_PORT = 3369;
static NSString *const FRAME_NAME = @"Curve";
static NSString *const NOT_RUNNING = @"Curve is not running. Add the Curve device to a track in Live, or open the Curve app.";

// Only scripts/check-window.sh sets this. It names a folder for the log, and for the commands at the end of this file.
static NSString *testFolder(void) { return NSProcessInfo.processInfo.environment[@"CURVE_WINDOW_TEST"]; }

static void note(NSString *text) {
    if (!testFolder()) return;
    NSString *line = [NSString stringWithFormat:@"%@ %@\n", NSDate.date, text];
    FILE *file = fopen([testFolder() stringByAppendingPathComponent:@"window.log"].fileSystemRepresentation, "a");
    if (file == NULL) return;
    fputs(line.UTF8String, file);
    fclose(file);
}

/// The port in a curve-window link, or 0. Any other program can send a link, so nothing else in it is used.
static NSInteger portIn(NSURL *link) {
    NSURLComponents *parts = [NSURLComponents componentsWithURL:link resolvingAgainstBaseURL:NO];
    NSURLQueryItem *item = parts.queryItems.firstObject;
    if (![parts.scheme.lowercaseString isEqual:@"curve-window"] || ![parts.host isEqual:@"open"]) return 0;
    if (parts.queryItems.count != 1 || ![item.name isEqual:@"port"]) return 0;
    NSInteger port = item.value.integerValue;
    if (![item.value isEqual:[NSString stringWithFormat:@"%ld", (long)port]]) return 0;
    return port >= FIRST_PORT && port <= LAST_PORT ? port : 0;
}

static BOOL isLive(NSRunningApplication *app) {
    return !app.terminated && [app.bundleIdentifier.lowercaseString hasPrefix:@"com.ableton.live"];
}

static NSRunningApplication *runningLive(void) {
    for (NSRunningApplication *app in NSWorkspace.sharedWorkspace.runningApplications) if (isLive(app)) return app;
    return nil;
}

static BOOL ask(NSString *title, NSString *detail, NSString *yes, NSString *no) {
    NSAlert *alert = [NSAlert new];
    alert.messageText = title;
    alert.informativeText = detail;
    [alert addButtonWithTitle:yes];
    if (no) [alert addButtonWithTitle:no];
    [NSApp activateIgnoringOtherApps:YES];
    return [alert runModal] == NSAlertFirstButtonReturn;
}

// --- The window and the page's view ---

@interface CurveWindow : NSWindow
@end

@implementation CurveWindow
// The page does not mark letter keys such as R as used, and macOS then plays the alert sound.
- (void)noResponderFor:(SEL)selector {
    if (selector != @selector(keyDown:)) [super noResponderFor:selector];
}
@end

@interface PageView : WKWebView
- (void)zoomBy:(CGFloat)amount at:(NSPoint)point;
@end

@implementation PageView {
    CGFloat _waiting;
    BOOL _sending;
}

// The first click while Live is active also presses the button under it.
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }

- (void)magnifyWithEvent:(NSEvent *)event {
    [self zoomBy:event.magnification at:[self convertPoint:event.locationInWindow fromView:nil]];
}

/// The page zooms its timeline with Ctrl and the wheel, which is also what Chrome makes of a pinch. WebKit does not.
- (void)zoomBy:(CGFloat)amount at:(NSPoint)point {
    _waiting -= 100 * log(MAX(0.1, 1 + amount));
    // A trackpad sends more events than the page can draw, so those that come meanwhile are added up.
    if (_sending) return;
    CGFloat change = _waiting;
    _waiting = 0;
    _sending = YES;
    NSString *script =
        @"(document.elementFromPoint(x, y) ?? document.body).dispatchEvent(new WheelEvent('wheel', {"
        @"deltaY, clientX: x, clientY: y, ctrlKey: true, bubbles: true, cancelable: true }));";
    CGFloat top = self.isFlipped ? point.y : NSHeight(self.bounds) - point.y;
    __weak PageView *view = self;
    [self callAsyncJavaScript:script arguments:@{@"x": @(point.x), @"y": @(top), @"deltaY": @(change)} inFrame:nil
               inContentWorld:WKContentWorld.pageWorld completionHandler:^(id result, NSError *error) {
        PageView *here = view;
        if (!here) return;
        here->_sending = NO;
        if (here->_waiting != 0) [here zoomBy:0 at:point];
    }];
}
@end

// --- "Download file" ---

/// Saves to a temporary file first, because the page takes its link back after ten seconds and the user may need longer.
API_AVAILABLE(macos(11.3))
@interface Saver : NSObject <WKDownloadDelegate>
@end

@implementation Saver {
    NSURL *_file;
    NSString *_name;
}

- (void)download:(WKDownload *)download decideDestinationUsingResponse:(NSURLResponse *)response
    suggestedFilename:(NSString *)name completionHandler:(void (^)(NSURL *))done {
    _name = name;
    _file = [NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString]];
    done(_file);
}

- (void)downloadDidFinish:(WKDownload *)download {
    NSData *data = [NSData dataWithContentsOfURL:_file];
    [NSFileManager.defaultManager removeItemAtURL:_file error:nil];
    dispatch_async(dispatch_get_main_queue(), ^{ [self save:data]; });
}

- (void)download:(WKDownload *)download didFailWithError:(NSError *)error resumeData:(NSData *)resumeData {
    ask(@"The file could not be saved.", error.localizedDescription, @"OK", nil);
}

- (void)save:(NSData *)data {
    NSURL *place = nil;
    if (testFolder()) place = [NSURL fileURLWithPath:[testFolder() stringByAppendingPathComponent:_name]];
    else {
        NSSavePanel *panel = [NSSavePanel savePanel];
        panel.nameFieldStringValue = _name;
        if ([panel runModal] != NSModalResponseOK) return;
        place = panel.URL;
    }
    NSError *error = nil;
    if (!data || ![data writeToURL:place options:NSDataWritingAtomic error:&error])
        ask(@"The file could not be saved.", error.localizedDescription ?: @"Try again, or use Copy text.", @"OK", nil);
}
@end

// --- The program ---

@interface Program : NSObject <NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate>
@end

@implementation Program {
    CurveWindow *_window;
    PageView *_page;
    NSBox *_cover;          // lies over the page until it has loaded, so there is no white flash
    NSTextField *_message;
    NSInteger _port;
    WKNavigation *_loading; // the load that this program asked for last
    BOOL _loaded;
    NSInteger _failures;
    NSTimer *_retry;
    id _saver;
}

- (void)applicationWillFinishLaunching:(NSNotification *)notification {
    [self makeMenu];
    [self makeWindow];
    NSNotificationCenter *center = NSWorkspace.sharedWorkspace.notificationCenter;
    [center addObserver:self selector:@selector(appBecameActive:) name:NSWorkspaceDidActivateApplicationNotification object:nil];
    [center addObserver:self selector:@selector(appQuit:) name:NSWorkspaceDidTerminateApplicationNotification object:nil];
    if (testFolder()) [self listenForTests];
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    // Opened without a link, for example with a double-click.
    if (!_port) [self openPort:FIRST_PORT];
}

- (void)application:(NSApplication *)application openURLs:(NSArray<NSURL *> *)links {
    NSInteger port = portIn(links.lastObject);
    note([NSString stringWithFormat:@"link for port %ld", (long)port]);
    if (port) [self openPort:port];
}

- (BOOL)applicationShouldHandleReopen:(NSApplication *)application hasVisibleWindows:(BOOL)visible {
    [self show];
    return NO;
}

- (void)openPort:(NSInteger)port {
    if (!_port) [self closeOtherCopies];
    BOOL changed = port != _port;
    _port = port;
    if (changed) _failures = 0;
    [self show];
    if (changed || !_loaded) [self load];
}

/// After an update, a copy from another folder can still be open. Two pages would save over each other.
- (void)closeOtherCopies {
    NSDate *end = [NSDate dateWithTimeIntervalSinceNow:3];
    NSString *name = NSBundle.mainBundle.bundleIdentifier;
    if (!name) return;
    for (NSRunningApplication *app in [NSRunningApplication runningApplicationsWithBundleIdentifier:name]) {
        if ([app isEqual:NSRunningApplication.currentApplication]) continue;
        [app terminate];
        while (!app.terminated && end.timeIntervalSinceNow > 0)
            [NSRunLoop.currentRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.1]];
    }
}

// --- Window ---

- (void)makeWindow {
    NSRect size = NSMakeRect(0, 0, 1280, 800);
    _window = [[CurveWindow alloc] initWithContentRect:size
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable
        backing:NSBackingStoreBuffered defer:NO];
    _window.title = @"Curve";
    _window.releasedWhenClosed = NO;
    _window.restorable = NO;
    _window.tabbingMode = NSWindowTabbingModeDisallowed;
    // Below 600 points the page changes to its layout for phones.
    _window.contentMinSize = NSMakeSize(620, 420);
    // Shows on the space that the user is in, also when Live is in full screen there.
    _window.collectionBehavior = NSWindowCollectionBehaviorMoveToActiveSpace | NSWindowCollectionBehaviorFullScreenAuxiliary;
    _window.delegate = self;
    NSColor *grey = [NSColor colorWithName:nil dynamicProvider:^NSColor *(NSAppearance *look) {
        // --bg in web/style.css
        BOOL dark = [[look bestMatchFromAppearancesWithNames:@[NSAppearanceNameAqua, NSAppearanceNameDarkAqua]] isEqual:NSAppearanceNameDarkAqua];
        CGFloat level = (dark ? 0x24 : 0xc9) / 255.0;
        return [NSColor colorWithSRGBRed:level green:level blue:level alpha:1];
    }];
    _window.backgroundColor = grey;

    WKWebViewConfiguration *settings = [WKWebViewConfiguration new];
    NSString *version = [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleShortVersionString"];
    settings.applicationNameForUserAgent = [@"CurveWindow/" stringByAppendingString:version ?: @"0"];
    NSView *content = _window.contentView;
    content.wantsLayer = YES;
    _page = [[PageView alloc] initWithFrame:content.bounds configuration:settings];
    _page.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    _page.navigationDelegate = self;
    _page.UIDelegate = self;
    _page.allowsLinkPreview = NO;
    [content addSubview:_page];

    _cover = [[NSBox alloc] initWithFrame:content.bounds];
    _cover.autoresizingMask = _page.autoresizingMask;
    _cover.boxType = NSBoxCustom;
    _cover.titlePosition = NSNoTitle;
    _cover.borderWidth = 0;
    _cover.fillColor = grey;
    [content addSubview:_cover];
    _message = [NSTextField wrappingLabelWithString:NOT_RUNNING];
    _message.alignment = NSTextAlignmentCenter;
    _message.font = [NSFont systemFontOfSize:14];
    _message.translatesAutoresizingMaskIntoConstraints = NO;
    [_cover addSubview:_message];
    [NSLayoutConstraint activateConstraints:@[
        [_message.centerXAnchor constraintEqualToAnchor:_cover.centerXAnchor],
        [_message.centerYAnchor constraintEqualToAnchor:_cover.centerYAnchor],
        [_message.widthAnchor constraintLessThanOrEqualToConstant:440],
    ]];

    [_window center];
    [_window setFrameUsingName:FRAME_NAME];
    [self keepOnScreen];
    [_window setFrameAutosaveName:FRAME_NAME];
}

/// The saved place may be on a screen that is no longer there, or larger than the one that is.
- (void)keepOnScreen {
    NSRect frame = _window.frame, room = (_window.screen ?: NSScreen.mainScreen).visibleFrame;
    if (NSIsEmptyRect(room)) return;
    frame.size.width = MIN(NSWidth(frame), NSWidth(room));
    frame.size.height = MIN(NSHeight(frame), NSHeight(room));
    NSRect title = NSMakeRect(NSMinX(frame), NSMaxY(frame) - 28, NSWidth(frame), 28);
    BOOL reachable = NO;
    for (NSScreen *screen in NSScreen.screens) {
        NSRect seen = NSIntersectionRect(title, screen.visibleFrame);
        if (NSWidth(seen) >= 100 && NSHeight(seen) >= 14) reachable = YES;
    }
    if (!reachable) {
        frame.origin.x = NSMidX(room) - NSWidth(frame) / 2;
        frame.origin.y = NSMidY(room) - NSHeight(frame) / 2;
    }
    if (!NSEqualRects(frame, _window.frame)) [_window setFrame:frame display:YES];
}

- (void)show {
    [self keepOnScreen];
    if (_window.miniaturized) [_window deminiaturize:nil];
    [self stackFor:NSRunningApplication.currentApplication];
    [NSApp activateIgnoringOtherApps:YES];
    [_window makeKeyAndOrderFront:nil];
    // macOS 14 can refuse to make a program active. The window must be visible even then.
    [_window orderFrontRegardless];
    [self focusPage];
}

/// WebKit offers a key to the page before the menu, but only while the page has the focus.
- (void)focusPage {
    if (_loaded && _window.firstResponder == _window) [_window makeFirstResponder:_page];
}

- (void)windowDidBecomeKey:(NSNotification *)notification { [self focusPage]; }

- (void)appBecameActive:(NSNotification *)notification {
    [self stackFor:notification.userInfo[NSWorkspaceApplicationKey]];
}

/// Above other windows while Live or Curve is active, and an ordinary window while anything else is.
- (void)stackFor:(NSRunningApplication *)app {
    BOOL near = isLive(app) || [app isEqual:NSRunningApplication.currentApplication];
    _window.level = near ? NSFloatingWindowLevel : NSNormalWindowLevel;
    note([NSString stringWithFormat:@"%@ is active, window level %ld", app.bundleIdentifier, (long)_window.level]);
    if (near || !_window.visible || !_window.onActiveSpace) return;
    // A window that stops floating stays in front of the program that the user has just chosen, so it goes behind it.
    NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
    for (NSDictionary *window in windows) {
        if ([window[(id)kCGWindowOwnerPID] intValue] != app.processIdentifier || [window[(id)kCGWindowLayer] intValue] != 0) continue;
        [_window orderWindow:NSWindowBelow relativeTo:[window[(id)kCGWindowNumber] integerValue]];
        return;
    }
}

// --- Closing ---

/// While Live runs, the page is kept, so that opening the window again is quick and Undo still works.
- (BOOL)windowShouldClose:(NSWindow *)window {
    NSRunningApplication *live = runningLive();
    if (live) {
        [_window orderOut:nil];
        [self giveFocusTo:live];
    } else [NSApp terminate:nil];
    return NO;
}

- (void)giveFocusTo:(NSRunningApplication *)live {
    if (!NSApp.active || !live) return;
#if __MAC_OS_X_VERSION_MAX_ALLOWED >= 140000
    if (@available(macOS 14.0, *)) [NSApp yieldActivationToApplication:live];
#endif
    [live activateWithOptions:NSApplicationActivateIgnoringOtherApps];
}

- (void)appQuit:(NSNotification *)notification {
    NSRunningApplication *app = notification.userInfo[NSWorkspaceApplicationKey];
    if ([app.bundleIdentifier.lowercaseString hasPrefix:@"com.ableton.live"] && !runningLive()) [NSApp terminate:nil];
}

- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)application {
    [_window saveFrameUsingName:FRAME_NAME];
    if (!_loaded) return NSTerminateNow;
    [self leavePage:@"Quit Anyway" then:^(BOOL leave) {
        note(leave ? @"quit" : @"quit cancelled");
        if (leave) [self giveFocusTo:runningLive()];
        else [self show];
        [NSApp replyToApplicationShouldTerminate:leave];
    }];
    return NSTerminateLater;
}

/// Lets the page save, and asks the user when it could not. WebKit does not do this for a program that quits, so the
/// page gets the two events that a browser sends (see web/transport.mjs).
- (void)leavePage:(NSString *)button then:(void (^)(BOOL leave))then {
    __block BOOL answered = NO;
    void (^answer)(BOOL) = ^(BOOL unsaved) {
        if (answered) return;
        answered = YES;
        then(!unsaved || ask(@"Your last changes are not saved.",
            @"Curve could not save them. To keep them, choose Cancel, then Session > Export file.", button, @"Cancel"));
    };
    NSString *script =
        @"dispatchEvent(new Event('pagehide'));"
        @"await new Promise((done) => { setTimeout(done, 400); });"
        @"const leaving = new Event('beforeunload', { cancelable: true });"
        @"dispatchEvent(leaving);"
        @"return leaving.defaultPrevented;";
    [_page callAsyncJavaScript:script arguments:nil inFrame:nil inContentWorld:WKContentWorld.pageWorld
             completionHandler:^(id result, NSError *error) { answer([result isEqual:@YES]); }];
    // A page that hangs must not keep the program open.
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ answer(NO); });
}

// --- Loading ---

- (NSURL *)address { return [NSURL URLWithString:[NSString stringWithFormat:@"http://127.0.0.1:%ld/", (long)_port]]; }

- (void)load {
    [_retry invalidate];
    _retry = nil;
    _loaded = NO;
    _cover.hidden = NO;
    _message.hidden = _failures < 2;
    // Without this, keys would still go to the page under the cover.
    [_window makeFirstResponder:nil];
    _loading = [_page loadRequest:[NSURLRequest requestWithURL:self.address
        cachePolicy:NSURLRequestUseProtocolCachePolicy timeoutInterval:10]];
}

- (void)loadAgainSoon {
    _failures++;
    _loaded = NO;
    _cover.hidden = NO;
    _message.hidden = _failures < 2;
    note([NSString stringWithFormat:@"waiting for %@", self.address]);
    [_retry invalidate];
    _retry = [NSTimer timerWithTimeInterval:1 target:self selector:@selector(load) userInfo:nil repeats:NO];
    [NSRunLoop.mainRunLoop addTimer:_retry forMode:NSRunLoopCommonModes];
}

- (void)reload:(id)sender {
    if (!_loaded) return [self load];
    [self leavePage:@"Reload Anyway" then:^(BOOL leave) { if (leave) [self load]; }];
}

- (void)webView:(WKWebView *)view didFinishNavigation:(WKNavigation *)navigation {
    note([NSString stringWithFormat:@"loaded %@", view.URL]);
    [_retry invalidate];
    _retry = nil;
    _loaded = YES;
    _failures = 0;
    // The page needs a moment to draw after its files have arrived.
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 100 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        if (!self->_loaded) return;
        self->_cover.hidden = YES;
        [self focusPage];
    });
}

- (void)webView:(WKWebView *)view didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    [self navigation:navigation failed:error];
}

- (void)webView:(WKWebView *)view didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    [self navigation:navigation failed:error];
}

- (void)navigation:(WKNavigation *)navigation failed:(NSError *)error {
    BOOL network = [error.domain isEqual:NSURLErrorDomain];
    // A load that a newer one replaced, and a link that went to the browser, are not failures of the server.
    if ((network && error.code == NSURLErrorCancelled) || (!network && navigation != _loading)) return;
    note([NSString stringWithFormat:@"not loaded: %@ %ld", error.domain, (long)error.code]);
    [self loadAgainSoon];
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)view {
    note(@"the page's process stopped");
    [self loadAgainSoon];
}

// --- Links ---

- (BOOL)isCurve:(NSURL *)url {
    return [url.scheme isEqual:@"http"] && [url.host isEqual:@"127.0.0.1"] && url.port.integerValue == _port;
}

- (void)openOutside:(NSURL *)url {
    if (![@[@"http", @"https"] containsObject:url.scheme.lowercaseString ?: @""] || [self isCurve:url]) return;
    note([NSString stringWithFormat:@"browser gets %@", url]);
    if (!testFolder()) [NSWorkspace.sharedWorkspace openURL:url];
}

- (void)webView:(WKWebView *)view decidePolicyForNavigationAction:(WKNavigationAction *)action
    decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    NSURL *url = action.request.URL;
    if ([url.scheme isEqual:@"blob"]) {
        if (@available(macOS 11.3, *)) return decide(action.shouldPerformDownload ? WKNavigationActionPolicyDownload : WKNavigationActionPolicyCancel);
        decide(WKNavigationActionPolicyCancel);
        ask(@"This version of macOS cannot save the file here.", @"Use Copy text instead, or update macOS to 11.3 or newer.", @"OK", nil);
        return;
    }
    BOOL here = action.targetFrame && [self isCurve:url];
    decide(here ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
    if (!here && (!action.targetFrame || action.targetFrame.mainFrame)) [self openOutside:url];
}

- (void)webView:(WKWebView *)view decidePolicyForNavigationResponse:(WKNavigationResponse *)response
    decisionHandler:(void (^)(WKNavigationResponsePolicy))decide {
    NSHTTPURLResponse *answer = (NSHTTPURLResponse *)response.response;
    BOOL refused = [answer isKindOfClass:NSHTTPURLResponse.class] && answer.statusCode >= 400;
    // Curve gives no page yet, so this counts as a failed load and is tried again.
    decide(refused || !response.canShowMIMEType ? WKNavigationResponsePolicyCancel : WKNavigationResponsePolicyAllow);
}

- (void)webView:(WKWebView *)view navigationAction:(WKNavigationAction *)action didBecomeDownload:(WKDownload *)download API_AVAILABLE(macos(11.3)) {
    // The download does not keep its delegate.
    _saver = [Saver new];
    download.delegate = _saver;
}

/// window.open. A link with target=_blank is already handled above.
- (WKWebView *)webView:(WKWebView *)view createWebViewWithConfiguration:(WKWebViewConfiguration *)settings
    forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features {
    [self openOutside:action.request.URL];
    return nil;
}

// --- Dialogs that the page asks for ---

- (void)webView:(WKWebView *)view runOpenPanelWithParameters:(WKOpenPanelParameters *)options
    initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSArray<NSURL *> *))done {
    NSOpenPanel *panel = [NSOpenPanel openPanel];
    panel.allowsMultipleSelection = options.allowsMultipleSelection;
    panel.canChooseDirectories = options.allowsDirectories;
    done([panel runModal] == NSModalResponseOK ? panel.URLs : nil);
}

- (void)webView:(WKWebView *)view runJavaScriptAlertPanelWithMessage:(NSString *)message
    initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(void))done {
    ask(@"Curve", message, @"OK", nil);
    done();
}

- (void)webView:(WKWebView *)view runJavaScriptConfirmPanelWithMessage:(NSString *)message
    initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(BOOL))done {
    done(ask(@"Curve", message, @"OK", @"Cancel"));
}

// --- Menu ---

/// The menu is never shown, because the program has no place in the Dock, but its keys work. WebKit gives a key such as
/// Cmd+Z to the page first, and to the menu only when the page did not use it, so in text fields these edit the text.
- (void)makeMenu {
    NSMenu *bar = [NSMenu new];
    NSMenu *(^add)(NSString *, NSArray *) = ^(NSString *title, NSArray *items) {
        NSMenu *menu = [[NSMenu alloc] initWithTitle:title];
        for (NSArray *item in items) [menu addItemWithTitle:item[0] action:NSSelectorFromString(item[1]) keyEquivalent:item[2]];
        [bar addItemWithTitle:title action:nil keyEquivalent:@""].submenu = menu;
        return menu;
    };
    add(@"Curve", @[@[@"Quit Curve", @"terminate:", @"q"]]);
    // A capital letter means with Shift.
    add(@"Edit", @[@[@"Undo", @"undo:", @"z"], @[@"Redo", @"redo:", @"Z"], @[@"Cut", @"cut:", @"x"], @[@"Copy", @"copy:", @"c"],
        @[@"Paste", @"paste:", @"v"], @[@"Select All", @"selectAll:", @"a"]]);
    add(@"View", @[@[@"Reload Curve", @"reload:", @"r"]]).itemArray.firstObject.target = self;
    add(@"Window", @[@[@"Close", @"performClose:", @"w"], @[@"Minimize", @"performMiniaturize:", @"m"]]);
    NSApp.mainMenu = bar;
}

// --- For scripts/check-window.sh ---

/// Reads one command at a time from the file "do", and writes what came of it to "answer".
- (void)listenForTests {
    NSString *file = [testFolder() stringByAppendingPathComponent:@"do"];
    NSTimer *timer = [NSTimer timerWithTimeInterval:0.1 repeats:YES block:^(NSTimer *same) {
        NSString *text = [NSString stringWithContentsOfFile:file encoding:NSUTF8StringEncoding error:nil];
        if (!text) return;
        [NSFileManager.defaultManager removeItemAtPath:file error:nil];
        NSRange space = [text rangeOfString:@" "];
        NSString *verb = space.length ? [text substringToIndex:space.location] : text;
        [self test:verb with:space.length ? [text substringFromIndex:NSMaxRange(space)] : @""];
    }];
    [NSRunLoop.mainRunLoop addTimer:timer forMode:NSRunLoopCommonModes];
}

- (void)answerTest:(id)value {
    [[value ?: @"nothing" description] writeToFile:[testFolder() stringByAppendingPathComponent:@"answer"]
        atomically:YES encoding:NSUTF8StringEncoding error:nil];
}

- (void)test:(NSString *)verb with:(NSString *)rest {
    NSArray<NSString *> *words = [rest componentsSeparatedByString:@" "];
    if ([verb isEqual:@"js"]) {
        [_page callAsyncJavaScript:rest arguments:nil inFrame:nil inContentWorld:WKContentWorld.pageWorld
                 completionHandler:^(id result, NSError *error) { [self answerTest:error ?: result]; }];
        return;
    }
    if ([verb isEqual:@"snapshot"]) {
        [_page takeSnapshotWithConfiguration:nil completionHandler:^(NSImage *image, NSError *error) {
            NSBitmapImageRep *bitmap = image ? [NSBitmapImageRep imageRepWithData:image.TIFFRepresentation] : nil;
            NSData *data = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
            [data writeToFile:[testFolder() stringByAppendingPathComponent:rest] atomically:YES];
            [self answerTest:data ? @"saved" : error];
        }];
        return;
    }
    if ([verb isEqual:@"key"]) {
        // "key z 6 command": the letter, its key code, and Cmd or Shift. It takes the way of a real key from here on.
        NSString *letter = [words[0] isEqual:@"space"] ? @" " : words[0];
        NSEventModifierFlags held = ([words containsObject:@"command"] ? NSEventModifierFlagCommand : 0)
            | ([words containsObject:@"shift"] ? NSEventModifierFlagShift : 0);
        for (NSNumber *type in @[@(NSEventTypeKeyDown), @(NSEventTypeKeyUp)])
            [NSApp postEvent:[NSEvent keyEventWithType:type.unsignedIntegerValue location:NSZeroPoint modifierFlags:held
                timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:_window.windowNumber context:nil characters:letter
                charactersIgnoringModifiers:letter isARepeat:NO keyCode:(unsigned short)words[1].integerValue] atStart:NO];
    }
    if ([verb isEqual:@"pinch"]) [_page zoomBy:words[0].doubleValue at:NSMakePoint(NSMidX(_page.bounds), NSMidY(_page.bounds))];
    if ([verb isEqual:@"frame"] && words.count == 4)
        [_window setFrame:NSMakeRect(words[0].doubleValue, words[1].doubleValue, words[2].doubleValue, words[3].doubleValue) display:YES];
    [self answerTest:[NSString stringWithFormat:@"visible %d, key %d, active %d, message %d, level %ld, frame %@", _window.visible,
        _window.keyWindow, NSApp.active, !_cover.hidden && !_message.hidden, (long)_window.level, NSStringFromRect(_window.frame)]];
}
@end

int main(void) {
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        // The app does not keep its delegate.
        static Program *program;
        program = [Program new];
        app.delegate = program;
        [app run];
    }
    return 0;
}
