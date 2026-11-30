#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

// AVAudioEngine and its nodes raise Objective-C exceptions (for example a player node
// started while the engine has just been stopped by a route change), which Swift cannot
// catch. This runs a block and returns the exception it raised, if any.
@interface SfxObjC : NSObject

+ (nullable NSException *)catching:(void (NS_NOESCAPE ^)(void))block NS_SWIFT_NAME(catching(_:));

@end

NS_ASSUME_NONNULL_END
