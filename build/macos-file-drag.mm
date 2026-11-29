#import <AppKit/AppKit.h>
#include <node_api.h>

static void SendEvent(napi_env env, napi_value callback, void *, void *data) {
  bool cancelled = *static_cast<bool *>(data);
  delete static_cast<bool *>(data);
  if (!env || !callback) return;
  napi_value argument, receiver;
  napi_get_boolean(env, cancelled, &argument);
  napi_get_undefined(env, &receiver);
  napi_call_function(env, receiver, callback, 1, &argument, nullptr);
}

@class EzShellPromiseDrag;
@interface EzShellFilePromise : NSObject <NSFilePromiseProviderDelegate, NSURLSessionDataDelegate>
@property(nonatomic, strong) NSDictionary *file;
@property(nonatomic, weak) EzShellPromiseDrag *owner;
@property(nonatomic, strong) NSURLSession *session;
@property(nonatomic, strong) NSFileHandle *output;
@property(nonatomic, strong) NSURL *partial;
@property(nonatomic, strong) NSURL *destination;
@property(nonatomic, copy) void (^completion)(NSError *);
@property(nonatomic) unsigned long long written;
@property(nonatomic, strong) NSArray<NSDictionary *> *pending;
@property(nonatomic) NSUInteger next;
@property(nonatomic, strong) NSDictionary *current;
@property(nonatomic, strong) NSURL *currentPath;
- (void)finish:(NSError *)error;
- (void)startNext;
@end

@interface EzShellPromiseDrag : NSObject <NSDraggingSource>
@property(nonatomic) napi_threadsafe_function events;
@property(nonatomic, strong) NSArray<EzShellFilePromise *> *files;
@property(nonatomic) NSUInteger activeTransfers;
@property(nonatomic) BOOL ended;
- (void)report:(BOOL)cancelled;
@end

static NSMutableSet<EzShellPromiseDrag *> *liveDrags;

@implementation EzShellPromiseDrag
- (NSDragOperation)draggingSession:(NSDraggingSession *)session sourceOperationMaskForDraggingContext:(NSDraggingContext)context {
  // A remote file promise is an export, not a local file to upload back.
  return context == NSDraggingContextWithinApplication ? NSDragOperationNone : NSDragOperationCopy;
}
- (BOOL)ignoreModifierKeysForDraggingSession:(NSDraggingSession *)session { return YES; }
- (void)report:(BOOL)cancelled {
  if (!self.events) return;
  bool *value = new bool(cancelled);
  if (napi_call_threadsafe_function(self.events, value, napi_tsfn_nonblocking) != napi_ok) delete value;
}
- (void)cleanUpWhenIdle {
  // Finder can request promises after the drag session has already ended.
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 30LL * 60 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
    if (self.activeTransfers) [self cleanUpWhenIdle];
    else [liveDrags removeObject:self];
  });
}
- (void)draggingSession:(NSDraggingSession *)session endedAtPoint:(NSPoint)point operation:(NSDragOperation)operation {
  self.ended = YES;
  BOOL cancelled = operation == NSDragOperationNone;
  [self report:cancelled];
  if (cancelled && !self.activeTransfers) [liveDrags removeObject:self];
  else [self cleanUpWhenIdle];
}
- (void)dealloc {
  if (_events) napi_release_threadsafe_function(_events, napi_tsfn_release);
}
@end

@implementation EzShellFilePromise
- (NSString *)filePromiseProvider:(NSFilePromiseProvider *)provider fileNameForType:(NSString *)type { return self.file[@"name"]; }
- (NSOperationQueue *)operationQueueForFilePromiseProvider:(NSFilePromiseProvider *)provider { return NSOperationQueue.mainQueue; }
- (void)filePromiseProvider:(NSFilePromiseProvider *)provider writePromiseToURL:(NSURL *)url completionHandler:(void (^)(NSError *))completion {
  // This is called by Finder after an accepted drop, never by a hover or click.
  if (self.completion) {
    completion([NSError errorWithDomain:@"EzShellFileDrag" code:1 userInfo:@{NSLocalizedDescriptionKey: @"This file is already being transferred."}]);
    return;
  }
  self.completion = completion;
  self.destination = url;
  self.owner.activeTransfers++;
  self.partial = [[url URLByDeletingLastPathComponent] URLByAppendingPathComponent:
    [@".ezshell-drag-" stringByAppendingString:NSUUID.UUID.UUIDString]];
  NSError *error = nil;
  BOOL directory = [self.file[@"directory"] boolValue];
  BOOL created = directory ? [NSFileManager.defaultManager createDirectoryAtURL:self.partial withIntermediateDirectories:NO attributes:nil error:&error] :
    [NSData.data writeToURL:self.partial options:NSDataWritingWithoutOverwriting error:&error];
  if (!created) { [self finish:error]; return; }
  self.pending = directory ? self.file[@"entries"] : @[self.file];
  self.next = 0;
  NSURLSessionConfiguration *config = NSURLSessionConfiguration.ephemeralSessionConfiguration;
  config.timeoutIntervalForRequest = 60;
  config.timeoutIntervalForResource = 7 * 24 * 60 * 60;
  config.connectionProxyDictionary = @{};
  self.session = [NSURLSession sessionWithConfiguration:config delegate:self delegateQueue:NSOperationQueue.mainQueue];
  [self startNext];
}
- (void)startNext {
  BOOL directory = [self.file[@"directory"] boolValue];
  while (self.next < self.pending.count) {
    self.current = self.pending[self.next++];
    self.currentPath = directory ? [self.partial URLByAppendingPathComponent:self.current[@"name"]] : self.partial;
    NSError *error = nil;
    if ([self.current[@"directory"] boolValue]) {
      if (![NSFileManager.defaultManager createDirectoryAtURL:self.currentPath withIntermediateDirectories:NO attributes:nil error:&error]) {
        [self finish:error]; return;
      }
      continue;
    }
    if (directory && ![NSData.data writeToURL:self.currentPath options:NSDataWritingWithoutOverwriting error:&error]) {
      [self finish:error]; return;
    }
    self.output = [NSFileHandle fileHandleForWritingToURL:self.currentPath error:&error];
    if (!self.output) { [self finish:error]; return; }
    self.written = 0;
    [[self.session dataTaskWithURL:[NSURL URLWithString:self.current[@"url"]]] resume];
    return;
  }
  [self finish:nil];
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task willPerformHTTPRedirection:(NSHTTPURLResponse *)response
        newRequest:(NSURLRequest *)request completionHandler:(void (^)(NSURLRequest *))completion { completion(nil); }
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveResponse:(NSURLResponse *)response
        completionHandler:(void (^)(NSURLSessionResponseDisposition))completion {
  BOOL valid = [response isKindOfClass:NSHTTPURLResponse.class] &&
    ((NSHTTPURLResponse *)response).statusCode == 200 &&
    response.expectedContentLength == [self.current[@"size"] longLongValue];
  completion(valid ? NSURLSessionResponseAllow : NSURLSessionResponseCancel);
}
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveData:(NSData *)data {
  NSError *error = nil;
  if (![self.output writeData:data error:&error]) { [task cancel]; [self finish:error]; return; }
  self.written += data.length;
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
  if (!self.completion) return;
  if (!error && self.written != [self.current[@"size"] unsignedLongLongValue]) {
    error = [NSError errorWithDomain:@"EzShellFileDrag" code:2 userInfo:@{NSLocalizedDescriptionKey: @"The file transfer was incomplete."}];
  }
  if (error) { [self finish:error]; return; }
  NSError *closeError = nil;
  [self.output closeAndReturnError:&closeError];
  self.output = nil;
  if (closeError) { [self finish:closeError]; return; }
  [NSFileManager.defaultManager setAttributes:@{NSFileModificationDate: [NSDate dateWithTimeIntervalSince1970:[self.current[@"modified"] doubleValue]]}
    ofItemAtPath:self.currentPath.path error:nil];
  [self startNext];
}
- (void)finish:(NSError *)error {
  if (!self.completion) return;
  [self.output closeAndReturnError:nil];
  self.output = nil;
  if (!error) {
    // moveItem fails if the destination already exists. Finder owns conflict handling.
    [NSFileManager.defaultManager moveItemAtURL:self.partial toURL:self.destination error:&error];
  }
  if (error && self.partial) [NSFileManager.defaultManager removeItemAtURL:self.partial error:nil];
  [self.session invalidateAndCancel];
  self.session = nil;
  self.pending = nil;
  void (^completion)(NSError *) = self.completion;
  self.completion = nil;
  self.owner.activeTransfers--;
  [self.owner report:NO];
  completion(error);
}
@end

static napi_value Start(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    size_t count = 3, bytes = 0, handleSize = 0;
    napi_value arguments[3], result;
    void *handle = nullptr;
    napi_valuetype callbackType;
    napi_get_cb_info(env, info, &count, arguments, nullptr, nullptr);
    if (count != 3 || ![NSThread isMainThread] ||
        napi_get_buffer_info(env, arguments[0], &handle, &handleSize) != napi_ok || handleSize != sizeof(void *) ||
        napi_get_value_string_utf8(env, arguments[1], nullptr, 0, &bytes) != napi_ok || bytes > 8 * 1024 * 1024 ||
        napi_typeof(env, arguments[2], &callbackType) != napi_ok || callbackType != napi_function) {
      napi_throw_type_error(env, nullptr, "Invalid native drag request.");
      return nullptr;
    }
    NSMutableData *json = [NSMutableData dataWithLength:bytes + 1];
    napi_get_value_string_utf8(env, arguments[1], (char *)json.mutableBytes, bytes + 1, &bytes);
    json.length = bytes;
    NSArray *files = [NSJSONSerialization JSONObjectWithData:json options:0 error:nil];
    if (![files isKindOfClass:NSArray.class] || !files.count || files.count > 50) {
      napi_throw_type_error(env, nullptr, "Invalid drag file list.");
      return nullptr;
    }
    if (!(NSEvent.pressedMouseButtons & 1)) {
      napi_value cancelled, receiver;
      napi_get_boolean(env, true, &cancelled);
      napi_get_undefined(env, &receiver);
      napi_call_function(env, receiver, arguments[2], 1, &cancelled, nullptr);
      napi_get_undefined(env, &result);
      return result;
    }
    NSView *view = (__bridge NSView *)(*(void **)handle);
    if (!view.window) { napi_throw_error(env, nullptr, "Drag window is closed."); return nullptr; }
    EzShellPromiseDrag *source = [EzShellPromiseDrag new];
    NSMutableArray *delegates = [NSMutableArray array], *items = [NSMutableArray array];
    NSPoint location = [view convertPoint:[view.window mouseLocationOutsideOfEventStream] fromView:nil];
    for (NSDictionary *file in files) {
      if (![file isKindOfClass:NSDictionary.class] || ![file[@"name"] isKindOfClass:NSString.class] ||
          ![file[@"url"] isKindOfClass:NSString.class] || ![file[@"size"] isKindOfClass:NSNumber.class]) {
        napi_throw_type_error(env, nullptr, "Invalid drag file."); return nullptr;
      }
      NSURL *url = [NSURL URLWithString:file[@"url"]];
      NSString *name = file[@"name"];
      if (![url.scheme isEqualToString:@"http"] || ![url.host isEqualToString:@"127.0.0.1"] ||
          !name.length || [name containsString:@"/"] || [name isEqualToString:@"."] || [name isEqualToString:@".."]) {
        napi_throw_type_error(env, nullptr, "Invalid drag file endpoint."); return nullptr;
      }
      if ([file[@"directory"] boolValue]) {
        NSArray *entries = file[@"entries"];
        if (![entries isKindOfClass:NSArray.class] || entries.count > 10000) {
          napi_throw_type_error(env, nullptr, "Invalid drag folder."); return nullptr;
        }
        NSMutableSet *names = [NSMutableSet set];
        for (NSDictionary *entry in entries) {
          if (![entry isKindOfClass:NSDictionary.class] || ![entry[@"name"] isKindOfClass:NSString.class] ||
              ![entry[@"url"] isKindOfClass:NSString.class] || ![entry[@"size"] isKindOfClass:NSNumber.class]) {
            napi_throw_type_error(env, nullptr, "Invalid drag folder entry."); return nullptr;
          }
          NSString *relative = entry[@"name"];
          NSURL *endpoint = [NSURL URLWithString:entry[@"url"]];
          BOOL unsafe = !relative.length || [relative hasPrefix:@"/"] || [relative containsString:@"\\"] ||
            ![endpoint.scheme isEqualToString:@"http"] || ![endpoint.host isEqualToString:@"127.0.0.1"] ||
            ![endpoint.port isEqual:url.port] || [names containsObject:relative.lowercaseString];
          for (NSString *component in [relative componentsSeparatedByString:@"/"]) {
            unsafe |= !component.length || [component isEqualToString:@"."] || [component isEqualToString:@".."];
          }
          if (unsafe) { napi_throw_type_error(env, nullptr, "Unsafe drag folder entry."); return nullptr; }
          [names addObject:relative.lowercaseString];
        }
      }
      EzShellFilePromise *delegate = [EzShellFilePromise new];
      delegate.file = file;
      delegate.owner = source;
      [delegates addObject:delegate];
      NSFilePromiseProvider *provider = [[NSFilePromiseProvider alloc] initWithFileType:[file[@"directory"] boolValue] ? @"public.folder" : @"public.data" delegate:delegate];
      NSDraggingItem *item = [[NSDraggingItem alloc] initWithPasteboardWriter:provider];
      NSImage *image = [NSWorkspace.sharedWorkspace iconForFileType:[file[@"directory"] boolValue] ? @"public.folder" : name.pathExtension];
      [item setDraggingFrame:NSMakeRect(location.x, location.y, 32, 32) contents:image];
      [items addObject:item];
    }
    napi_value resource;
    napi_create_string_utf8(env, "EzShell file promises", NAPI_AUTO_LENGTH, &resource);
    napi_threadsafe_function events;
    if (napi_create_threadsafe_function(env, arguments[2], nullptr, resource, 0, 1, nullptr, nullptr, nullptr, SendEvent, &events) != napi_ok) {
      napi_throw_error(env, nullptr, "File promise callback failed."); return nullptr;
    }
    napi_unref_threadsafe_function(env, events);
    source.events = events;
    source.files = delegates;
    if (!liveDrags) liveDrags = [NSMutableSet set];
    [liveDrags addObject:source];
    NSEvent *event = [NSEvent mouseEventWithType:NSEventTypeLeftMouseDragged
      location:[view.window mouseLocationOutsideOfEventStream] modifierFlags:0
      timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:view.window.windowNumber context:nil eventNumber:0 clickCount:1 pressure:1];
    @try {
      NSDraggingSession *session = [view beginDraggingSessionWithItems:items event:event source:source];
      session.draggingFormation = NSDraggingFormationList;
    } @catch (NSException *exception) {
      [liveDrags removeObject:source];
      napi_throw_error(env, nullptr, exception.reason.UTF8String);
      return nullptr;
    }
    napi_get_undefined(env, &result);
    return result;
  }
}

NAPI_MODULE_INIT() {
  napi_value start;
  napi_create_function(env, "start", NAPI_AUTO_LENGTH, Start, nullptr, &start);
  napi_set_named_property(env, exports, "start", start);
  return exports;
}
