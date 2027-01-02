import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { showToast } from '@/components/overlay';
import { theme, type ThemePack } from '@/core/theme';
import { bakeCoverBitmap } from '@/infra/bakeCoverBitmap';
import { pickFile } from '@/infra/documentPicker';
import { pickPhoto } from '@/infra/photoPicker';
import { showActionSheetPanel } from '@/widgets/overlays/ActionSheetPanel';

import { useBackgroundEditor } from './useBackgroundEditor';

jest.mock('@/components/overlay', () => ({ showToast: jest.fn() }));
jest.mock('@/core/theme', () => ({
    THEME_BACKGROUND_BLUR_DEFAULT: 3,
    theme: {
        getPreferences: () => ({ packs: [] }),
        setPackBackground: jest.fn(),
    },
}));
jest.mock('@/i18n', () => ({ useT: () => (k: string) => k }));
jest.mock('@/infra/bakeCoverBitmap', () => ({
    bakeCoverBitmap: jest.fn(async () => ({ base64: 'jpg' })),
}));
jest.mock('@/infra/documentPicker', () => ({ pickFile: jest.fn() }));
jest.mock('@/infra/photoPicker', () => ({
    canPickPhoto: true,
    pickPhoto: jest.fn(),
}));
jest.mock('@/widgets/overlays/ActionSheetPanel', () => ({
    showActionSheetPanel: jest.fn(),
}));
jest.mock('../lib/wallpaperAccent', () => ({}));

let choose: () => void;
let view: ReactTestRenderer;
function Editor() {
    choose = useBackgroundEditor({
        id: 'night',
        background: { scale: 2, focusX: 0.2 },
    } as ThemePack).pick;
    return null;
}
const pick = async (index: number) => {
    act(() => choose());
    const { items } = jest.mocked(showActionSheetPanel).mock.calls.at(-1)![0];
    await act(async () => {
        items[index]!.onPress();
    });
};
beforeEach(() => {
    jest.clearAllMocks();
    act(() => {
        view = create(<Editor />);
    });
});
afterEach(() => {
    act(() => view.unmount());
});

it('系统相册只处理选择的图片，沿用裁剪参数，保存后释放临时副本', async () => {
    const release = jest.fn();
    const photo = { uri: 'file:///tmp/photo.jpg', name: 'photo.jpg', release };
    jest.mocked(pickPhoto).mockResolvedValue(photo);
    await pick(0);
    expect(bakeCoverBitmap).toHaveBeenCalledWith(
        expect.objectContaining({
            sourceUri: photo.uri,
            scale: 2,
            focusX: 0.2,
        }),
    );
    expect(theme.setPackBackground).toHaveBeenCalledWith(
        'night',
        expect.objectContaining({
            source: { kind: 'pick', uri: photo.uri, name: 'photo.jpg' },
            imageBase64: 'jpg',
        }),
    );
    expect(release).toHaveBeenCalledTimes(1);
    expect(pickFile).not.toHaveBeenCalled();
});
it('取消相册不影响原背景，文件选择仍可使用', async () => {
    jest.mocked(pickPhoto).mockResolvedValueOnce(undefined);
    await pick(0);
    expect(theme.setPackBackground).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
    jest.mocked(pickFile).mockResolvedValueOnce({
        uri: 'file:///tmp/file.png',
        name: 'file.png',
    });
    await pick(1);
    expect(pickFile).toHaveBeenCalledWith({ types: ['image/*'] });
    expect(theme.setPackBackground).toHaveBeenCalledTimes(1);
});
it('烘焙失败也清理相册副本并保留旧主题', async () => {
    const release = jest.fn();
    jest.mocked(pickPhoto).mockResolvedValueOnce({
        uri: 'file:///tmp/photo.jpg',
        name: 'photo.jpg',
        release,
    });
    jest.mocked(bakeCoverBitmap).mockRejectedValueOnce(
        new Error('invalid image'),
    );
    await pick(0);
    expect(theme.setPackBackground).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledTimes(1);
});
