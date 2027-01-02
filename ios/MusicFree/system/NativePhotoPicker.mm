#import "NativePhotoPicker.h"

#import <ImageIO/ImageIO.h>
#import <PhotosUI/PhotosUI.h>
#import <React/RCTUtils.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>

// 只读用户在 PHPicker 中选择的那张图片。把 HEIC 等格式转成背景编辑器能解码的 JPEG，
// 在缩略图阶段处理方向、限制尺寸，避免同时解码整张原图和背景位图。
static NSString *MFPhotoCachePath(NSURL *sourceURL) {
    CGImageSourceRef source = CGImageSourceCreateWithURL((__bridge CFURLRef)sourceURL, nil);
    if (!source) return nil;
    NSDictionary *options = @{
        (__bridge NSString *)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
        (__bridge NSString *)kCGImageSourceCreateThumbnailWithTransform: @YES,
        (__bridge NSString *)kCGImageSourceThumbnailMaxPixelSize: @4096,
    };
    CGImageRef image = CGImageSourceCreateThumbnailAtIndex(source, 0, (__bridge CFDictionaryRef)options);
    CFRelease(source);
    if (!image) return nil;
    NSString *name = [NSString stringWithFormat:@"musicfree-photo-%@.jpg", NSUUID.UUID.UUIDString];
    NSURL *url = [NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:name]];
    CGImageDestinationRef dest = CGImageDestinationCreateWithURL(
        (__bridge CFURLRef)url, (__bridge CFStringRef)UTTypeJPEG.identifier, 1, nil);
    BOOL saved = NO;
    if (dest) {
        NSDictionary *encoding = @{(__bridge NSString *)kCGImageDestinationLossyCompressionQuality: @0.95};
        CGImageDestinationAddImage(dest, image, (__bridge CFDictionaryRef)encoding);
        saved = CGImageDestinationFinalize(dest);
        CFRelease(dest);
    }
    CGImageRelease(image);
    if (!saved) [NSFileManager.defaultManager removeItemAtURL:url error:nil];
    return saved ? url.path : nil;
}

@interface NativePhotoPicker () <PHPickerViewControllerDelegate, UIAdaptivePresentationControllerDelegate>
@property(nonatomic, weak) PHPickerViewController *activePicker;
@property(nonatomic, copy) RCTPromiseResolveBlock resolve;
@property(nonatomic, copy) RCTPromiseRejectBlock reject;
@end

@implementation NativePhotoPicker

RCT_EXPORT_MODULE()

- (void)pickPhoto:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
    dispatch_async(dispatch_get_main_queue(), ^{
        UIViewController *presenter = RCTPresentedViewController();
        if (self.resolve || !presenter.view.window || presenter.isBeingDismissed) {
            reject(@"picker_busy", @"Photo picker unavailable", nil);
            return;
        }
        PHPickerConfiguration *config = [[PHPickerConfiguration alloc] init];
        config.filter = PHPickerFilter.imagesFilter;
        config.selectionLimit = 1;
        PHPickerViewController *picker = [[PHPickerViewController alloc] initWithConfiguration:config];
        picker.delegate = self;
        self.activePicker = picker;
        self.resolve = resolve;
        self.reject = reject;
        [presenter presentViewController:picker animated:YES completion:nil];
        picker.presentationController.delegate = self;
    });
}

// 下滑关闭时也要结束本次请求，否则编辑器会一直处于忙碌状态。
- (void)presentationControllerDidDismiss:(UIPresentationController *)presentationController {
    if (presentationController.presentedViewController != self.activePicker) return;
    RCTPromiseResolveBlock resolve = self.resolve;
    self.activePicker = nil;
    self.resolve = nil;
    self.reject = nil;
    if (resolve) resolve(@"");
}

- (void)picker:(PHPickerViewController *)picker didFinishPicking:(NSArray<PHPickerResult *> *)results {
    if (picker != self.activePicker) return;
    RCTPromiseResolveBlock resolve = self.resolve;
    RCTPromiseRejectBlock reject = self.reject;
    self.activePicker = nil;
    self.resolve = nil;
    self.reject = nil;
    [picker dismissViewControllerAnimated:YES completion:nil];
    if (!resolve) return;
    NSItemProvider *provider = results.firstObject.itemProvider;
    if (!provider) {
        resolve(@"");
        return;
    }
    [provider loadFileRepresentationForTypeIdentifier:UTTypeImage.identifier
                                   completionHandler:^(NSURL *url, NSError *error) {
        // 回调结束后系统会回收 provider 的临时文件，必须在这里完成读取。
        NSString *path = url ? MFPhotoCachePath(url) : nil;
        if (path) resolve(path);
        else reject(@"photo_unreadable", @"Unable to load selected photo", error);
    }];
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params {
    return std::make_shared<facebook::react::NativePhotoPickerSpecJSI>(params);
}

@end
