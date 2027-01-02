import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { downloadCleanup } from '@/core/download';
import { localMusic } from '@/core/localMusic';
import { showConfirmDialog } from '@/widgets/overlays/ConfirmDialog';

import { showDownloadCleanup } from './DownloadCleanupPanel';

jest.mock('@/components/overlay', () => ({
    definePanel: (component: unknown) => component,
    showToast: jest.fn(),
}));
jest.mock('react-native-gesture-handler', () => ({
    FlatList: ({
        data,
        renderItem,
    }: {
        data: unknown[];
        renderItem: (row: unknown) => React.ReactElement;
    }) =>
        data.map((item, index) =>
            jest
                .requireActual('react')
                .cloneElement(renderItem({ item }), { key: index }),
        ),
}));
jest.mock('@/components/ui/Button', () => ({ Button: 'Button' }));
jest.mock('@/components/ui/Checkbox', () => ({ Checkbox: 'Checkbox' }));
jest.mock('@/components/ui/Text', () => ({ Text: 'Text' }));
jest.mock('@/core/download', () => ({ downloadCleanup: { scan: jest.fn() } }));
jest.mock('@/core/localMusic', () => ({
    localMusic: { requestFileWriteAccess: jest.fn() },
}));
jest.mock('@/widgets/overlays/ConfirmDialog', () => ({
    showConfirmDialog: jest.fn(),
}));
jest.mock('@/design', () => ({ space: {} }));
jest.mock('@/i18n', () => ({
    useT: () => (key: string, params?: { size: string }) => params?.size ?? key,
}));

const Panel = showDownloadCleanup as unknown as React.ComponentType<{
    close: () => void;
}>;
const apply = jest.fn();
const close = jest.fn();
let view: ReactTestRenderer;
const buttons = () => view.root.findAllByType('Button' as never);
const rows = () =>
    view.root.findAll(
        node =>
            node.props.accessibilityRole === 'checkbox' &&
            typeof node.props.onPress === 'function',
        { deep: false },
    );
const run = () =>
    act(async () => {
        await buttons()[1]!.props.onPress();
    });

beforeEach(async () => {
    jest.clearAllMocks();
    const keep = { path: '/d/keep.mp3', size: 50 };
    jest.mocked(downloadCleanup.scan).mockResolvedValue({
        root: '/d',
        skipped: 0,
        items: [
            {
                kind: 'duplicate',
                file: { path: '/d/copy.mp3', size: 50 },
                keep,
            },
            { kind: 'temporary', file: { path: '/d/residue', size: 12 } },
            { kind: 'quality', file: { path: '/d/low.mp3', size: 30 }, keep },
        ],
        apply,
    } as never);
    jest.mocked(localMusic.requestFileWriteAccess).mockResolvedValue('granted');
    apply.mockResolvedValue({ cleaned: 2, bytes: 42, skipped: 0 });
    await act(async () => {
        view = create(<Panel close={close} />);
    });
});
afterEach(() => {
    act(() => view.unmount());
});

it('仅默认选择完全重复和残留，确认显示勾选项目的总大小；取消或无权限都不执行', async () => {
    expect(rows().map(row => row.props.accessibilityState.checked)).toEqual([
        true,
        true,
        false,
    ]);
    jest.mocked(showConfirmDialog).mockResolvedValueOnce(false);
    await run();
    expect(showConfirmDialog).toHaveBeenCalledWith(
        expect.objectContaining({ message: '62 B', danger: true }),
    );
    expect(localMusic.requestFileWriteAccess).not.toHaveBeenCalled();
    jest.mocked(showConfirmDialog).mockResolvedValueOnce(true);
    jest.mocked(localMusic.requestFileWriteAccess).mockResolvedValueOnce(
        'denied',
    );
    await run();
    expect(apply).not.toHaveBeenCalled();
});
it('修改选择后重新统计空间，仅提交用户确认的路径', async () => {
    act(() => rows()[0]!.props.onPress());
    act(() => rows()[2]!.props.onPress());
    jest.mocked(showConfirmDialog).mockResolvedValueOnce(true);
    await run();
    expect(showConfirmDialog).toHaveBeenCalledWith(
        expect.objectContaining({ message: '42 B' }),
    );
    expect(apply).toHaveBeenCalledWith(new Set(['/d/residue', '/d/low.mp3']));
    expect(close).toHaveBeenCalledTimes(1);
});
