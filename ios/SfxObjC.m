#import "SfxObjC.h"

@implementation SfxObjC

+ (nullable NSException *)catching:(void (NS_NOESCAPE ^)(void))block
{
  @try {
    block();
    return nil;
  } @catch (NSException *exception) {
    return exception;
  }
}

@end
