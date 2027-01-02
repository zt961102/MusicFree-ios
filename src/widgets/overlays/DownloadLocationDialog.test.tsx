import { shareAsync } from 'expo-sharing';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { copyText } from '@/infra/clipboard';

import { showDownloadLocationDialog } from './DownloadLocationDialog';

jest.mock('@/components/overlay', () => ({
    defineDialog: (view: unknown) => view,
    showToast: jest.fn(),
}));
jest.mock('@/components/ui/Button', () => ({ Button: 'Button' }));
jest.mock('@/components/ui/Text', () => ({ Text: 'Text' }));
jest.mock('@/design', () => ({ space: {} }));
jest.mock('@/i18n', () => ({ useT: () => (key: string) => key }));
jest.mock('@/infra/clipboard', () => ({
    copyText: jest.fn(async () => undefined),
}));
jest.mock('expo-sharing', () => ({
    shareAsync: jest.fn(async () => undefined),
}));

const Dialog = showDownloadLocationDialog as unknown as React.ComponentType<{
    payload: Parameters<typeof showDownloadLocationDialog>[0];
    close: () => void;
}>;

it('文件位置完整展示并复制原始路径，只给导出的文件 URI 做编码', async () => {
    const dir =
        '/var/mobile/Containers/Data/Application/long-path/Documents/download';
    const path = dir + '/样本 #100%.mp3';
    const close = jest.fn();
    let renderer!: ReactTestRenderer;
    act(() => {
        renderer = create(
            <Dialog payload={{ kind: 'file', path }} close={close} />,
        );
    });
    const button = (name: string) =>
        renderer.root
            .findAllByType('Button' as never)
            .find(b => b.props.children === 'downloadLocationDialog.' + name);
    expect(renderer.root.findByProps({ selectable: true }).props.children).toBe(
        path,
    );
    await act(async () => {
        await button('copyPath')!.props.onPress();
    });
    expect(copyText).toHaveBeenCalledWith(path);
    expect(close).not.toHaveBeenCalled();
    act(() => {
        button('exportFile')!.props.onPress();
    });
    expect(shareAsync).toHaveBeenCalledWith(
        'file://' + dir + '/%E6%A0%B7%E6%9C%AC%20%23100%25.mp3',
        expect.anything(),
    );
    expect(close).toHaveBeenCalledTimes(1);
    act(() => {
        renderer.update(
            <Dialog payload={{ kind: 'directory', path: dir }} close={close} />,
        );
    });
    expect(renderer.root.findByProps({ selectable: true }).props.children).toBe(
        dir,
    );
    expect(button('exportFile')).toBeUndefined();
    act(() => renderer.unmount());
});
