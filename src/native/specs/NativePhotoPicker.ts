import { TurboModuleRegistry, type TurboModule } from 'react-native';

/** iOS 系统选图器。返回缓存文件的裸路径，取消返回空串。 */
export interface Spec extends TurboModule {
    pickPhoto(): Promise<string>;
}

export default TurboModuleRegistry.get<Spec>('NativePhotoPicker');
