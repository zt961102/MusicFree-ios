import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { download, useDownloadTasks } from '@/core/download';

import { ActiveDownloadPane } from './ActiveDownloadPane';

import type { ActiveDownloadRecord } from '@/core/download';

jest.mock('@/components/layout/ContentColumn', () => ({
    ContentColumn: 'Column',
}));
jest.mock('@/components/ui/Button', () => ({ Button: 'Button' }));
jest.mock('@/components/ui/MediaList', () => ({
    MediaList: ({
        ListHeaderComponent,
    }: {
        ListHeaderComponent: React.ReactElement | null;
    }) => ListHeaderComponent,
}));
jest.mock('@/core/download', () => ({
    download: { retry: jest.fn() },
    useDownloadTasks: jest.fn(),
}));
jest.mock('@/design', () => ({ space: {} }));
jest.mock('@/i18n', () => ({ useT: () => (key: string) => key }));
jest.mock('./DownloadTaskRow', () => ({ DownloadTaskRow: 'Row' }));

const failed = ['1', '2'].map(
    id =>
        ({
            state: 'failed',
            item: { platform: 'demo', id },
        } as ActiveDownloadRecord),
);

it('失败列表有任务才提供全部重试，按列表顺序每首重试一次', () => {
    jest.mocked(useDownloadTasks).mockReturnValue(failed);
    let renderer!: ReactTestRenderer;
    act(() => {
        renderer = create(<ActiveDownloadPane filter="failed" />);
    });
    expect(useDownloadTasks).toHaveBeenCalledWith('failed');
    const retryAll = renderer.root.findByType('Button' as never);
    expect(retryAll.props.children).toBe('downloadManager.retryAll');
    act(() => {
        retryAll.props.onPress();
    });
    expect(jest.mocked(download.retry).mock.calls).toEqual(
        failed.map(r => [r.item]),
    );
    jest.mocked(useDownloadTasks).mockReturnValue([]);
    act(() => {
        renderer.update(<ActiveDownloadPane filter="failed" />);
    });
    expect(renderer.toJSON()).toBeNull();
    jest.mocked(useDownloadTasks).mockReturnValue([
        { ...failed[0]!, state: 'pending' },
    ]);
    act(() => {
        renderer.update(<ActiveDownloadPane filter="inProgress" />);
    });
    expect(renderer.toJSON()).toBeNull();
    act(() => renderer.unmount());
});
