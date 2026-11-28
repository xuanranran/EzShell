#import <Sparkle/Sparkle.h>
#include <node_api.h>
#include <algorithm>
#include <memory>
#include <string>

struct UpdateEvent {
  int progress;
  std::string error;
};

static void DeliverEvent(napi_env env, napi_value callback, void *, void *data) {
  std::unique_ptr<UpdateEvent> event(static_cast<UpdateEvent *>(data));
  if (!env || !callback) return;
  napi_handle_scope scope;
  if (napi_open_handle_scope(env, &scope) != napi_ok) return;
  napi_value receiver, arguments[2];
  napi_get_undefined(env, &receiver);
  if (event->progress < 0) napi_get_null(env, &arguments[0]);
  else napi_create_int32(env, event->progress, &arguments[0]);
  if (event->error.empty()) napi_get_undefined(env, &arguments[1]);
  else napi_create_string_utf8(env, event->error.c_str(), event->error.size(), &arguments[1]);
  napi_call_function(env, receiver, callback, 2, arguments, nullptr);
  napi_close_handle_scope(env, scope);
}

@interface EzShellUpdateDriver : NSObject <SPUUserDriver, SPUUpdaterDelegate>
@property(nonatomic, copy) NSString *expectedVersion;
@property(nonatomic) napi_threadsafe_function events;
@property(nonatomic) uint64_t received;
@property(nonatomic) uint64_t expectedLength;
@property(nonatomic) int lastProgress;
- (void)finish:(NSString *)error;
@end

@implementation EzShellUpdateDriver
- (void)emitProgress:(int)progress error:(NSString *)error {
  if (!self.events) return;
  const char *message = error.UTF8String;
  auto event = std::make_unique<UpdateEvent>(UpdateEvent{progress, message ? message : ""});
  if (napi_call_threadsafe_function(self.events, event.get(), napi_tsfn_nonblocking) == napi_ok) event.release();
}

- (void)progress:(int)percent {
  if (percent == self.lastProgress) return;
  self.lastProgress = percent;
  [self emitProgress:percent error:nil];
}

- (void)finish:(NSString *)error {
  if (!self.events) return;
  [self emitProgress:-1 error:error];
  napi_release_threadsafe_function(self.events, napi_tsfn_release);
  self.events = nullptr;
}

- (void)showUpdatePermissionRequest:(SPUUpdatePermissionRequest *)request reply:(void (^)(SUUpdatePermissionResponse *))reply {
  reply([[SUUpdatePermissionResponse alloc] initWithAutomaticUpdateChecks:NO sendSystemProfile:NO]);
}

- (void)showUserInitiatedUpdateCheckWithCancellation:(void (^)(void))cancellation {}

- (void)showUpdateFoundWithAppcastItem:(SUAppcastItem *)item state:(SPUUserUpdateState *)state reply:(void (^)(SPUUserUpdateChoice))reply {
  if (!self.events || !state.userInitiated || item.informationOnlyUpdate ||
      ![item.displayVersionString isEqualToString:self.expectedVersion]) {
    [self finish:@"Sparkle 返回了不同的更新版本，请重新检查。"];
    reply(SPUUserUpdateChoiceDismiss);
    return;
  }
  reply(SPUUserUpdateChoiceInstall);
}

- (void)showUpdateReleaseNotesWithDownloadData:(SPUDownloadData *)data {}
- (void)showUpdateReleaseNotesFailedToDownloadWithError:(NSError *)error {}

- (void)showUpdateNotFoundWithError:(NSError *)error acknowledgement:(void (^)(void))acknowledgement {
  [self finish:error.localizedDescription];
  acknowledgement();
}

- (void)showUpdaterError:(NSError *)error acknowledgement:(void (^)(void))acknowledgement {
  [self finish:error.localizedDescription];
  acknowledgement();
}

- (void)showDownloadInitiatedWithCancellation:(void (^)(void))cancellation {
  self.received = 0;
  self.expectedLength = 0;
}
- (void)showDownloadDidReceiveExpectedContentLength:(uint64_t)length { self.expectedLength = length; }
- (void)showDownloadDidReceiveDataOfLength:(uint64_t)length {
  self.received += length;
  if (!self.expectedLength) return;
  [self progress:static_cast<int>(std::min(99.0, 100.0 * self.received / self.expectedLength))];
}
- (void)showDownloadDidStartExtractingUpdate { [self progress:100]; }
- (void)showExtractionReceivedProgress:(double)progress {}
- (void)showReadyToInstallAndRelaunch:(void (^)(SPUUserUpdateChoice))reply {
  [self progress:100];
  reply(self.events ? SPUUserUpdateChoiceInstall : SPUUserUpdateChoiceDismiss);
}
- (void)showInstallingUpdateWithApplicationTerminated:(BOOL)terminated retryTerminatingApplication:(void (^)(void))retry {
  [self progress:100];
}
- (void)showUpdateInstalledAndRelaunched:(BOOL)relaunched acknowledgement:(void (^)(void))acknowledgement {
  [self finish:nil];
  acknowledgement();
}
- (void)dismissUpdateInstallation {}
- (void)updater:(SPUUpdater *)updater didFinishUpdateCycleForUpdateCheck:(SPUUpdateCheck)check error:(NSError *)error {
  if (self.events) [self finish:error.localizedDescription ?: @"更新未完成，请重新检查。"];
}
@end

static napi_value Install(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    static EzShellUpdateDriver *driver;
    static SPUUpdater *updater;
    size_t argc = 2;
    napi_value arguments[2];
    char version[40];
    size_t bytes = 0;
    napi_valuetype callbackType;
    if (napi_get_cb_info(env, info, &argc, arguments, nullptr, nullptr) != napi_ok || argc != 2 ||
        napi_get_value_string_utf8(env, arguments[0], version, sizeof(version), &bytes) != napi_ok ||
        !bytes || bytes >= sizeof(version) - 1 || napi_typeof(env, arguments[1], &callbackType) != napi_ok ||
        callbackType != napi_function || ![NSThread isMainThread]) {
      napi_throw_type_error(env, nullptr, "Invalid Sparkle update request");
      return nullptr;
    }
    if (!updater) {
      NSBundle *bundle = NSBundle.mainBundle;
      driver = [[EzShellUpdateDriver alloc] init];
      SPUUpdater *candidate = [[SPUUpdater alloc] initWithHostBundle:bundle applicationBundle:bundle userDriver:driver delegate:driver];
      NSError *error = nil;
      if (![candidate startUpdater:&error]) {
        napi_throw_error(env, nullptr, error.localizedDescription.UTF8String ?: "Sparkle failed to start");
        return nullptr;
      }
      candidate.automaticallyChecksForUpdates = NO;
      updater = candidate;
    }
    if (driver.events || updater.sessionInProgress || !updater.canCheckForUpdates) {
      napi_throw_error(env, nullptr, "Sparkle is busy");
      return nullptr;
    }
    napi_value resourceName;
    napi_threadsafe_function events;
    napi_create_string_utf8(env, "EzShell Sparkle update", NAPI_AUTO_LENGTH, &resourceName);
    if (napi_create_threadsafe_function(env, arguments[1], nullptr, resourceName, 0, 1,
        nullptr, nullptr, nullptr, DeliverEvent, &events) != napi_ok) {
      napi_throw_error(env, nullptr, "Sparkle progress connection failed");
      return nullptr;
    }
    napi_unref_threadsafe_function(env, events);
    driver.events = events;
    driver.lastProgress = 0;
    driver.expectedVersion = [NSString stringWithUTF8String:version];
    [updater checkForUpdates];
    napi_value result;
    napi_get_undefined(env, &result);
    return result;
  }
}

NAPI_MODULE_INIT() {
  napi_value install;
  napi_create_function(env, "install", NAPI_AUTO_LENGTH, Install, nullptr, &install);
  napi_set_named_property(env, exports, "install", install);
  return exports;
}
