import { unlink } from '@dr.pogodin/react-native-fs';

import Native from '@/native/specs/NativePhotoPicker';
import { localPathToUri } from '@/utils/media';

const canPickPhoto = Native != null;

async function pickPhoto() {
    const path = await Native?.pickPhoto();
    if (!path) return undefined;
    return {
        uri: localPathToUri(path),
        name: path.slice(path.lastIndexOf('/') + 1),
        release: () => unlink(path).catch(() => undefined),
    };
}

export { canPickPhoto, pickPhoto };
