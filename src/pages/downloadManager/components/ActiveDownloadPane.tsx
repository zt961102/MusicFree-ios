import { ContentColumn } from '@/components/layout/ContentColumn';
import { Button } from '@/components/ui/Button';
import { MediaList } from '@/components/ui/MediaList';
import { download, useDownloadTasks } from '@/core/download';
import { space } from '@/design';
import { useT } from '@/i18n';

import { DownloadTaskRow } from './DownloadTaskRow';

import type {
    ActiveDownloadFilter,
    ActiveDownloadRecord,
} from '@/core/download';
import type { StyleProp, ViewStyle } from 'react-native';

interface ActiveDownloadPaneProps {
    filter: ActiveDownloadFilter;
    contentContainerStyle?: StyleProp<ViewStyle>;
}

export function ActiveDownloadPane({
    filter,
    contentContainerStyle,
}: ActiveDownloadPaneProps) {
    const t = useT();
    const tasks = useDownloadTasks(filter);

    return (
        <MediaList
            data={tasks}
            keyExtractor={keyOf}
            renderItem={({ item }) => <DownloadTaskRow record={item} />}
            ListHeaderComponent={
                filter === 'failed' && tasks.length > 0 ? (
                    <ContentColumn kind="list">
                        <Button
                            variant="soft"
                            icon="refresh-cw"
                            style={{
                                marginHorizontal: space.lg,
                                marginVertical: space.sm,
                            }}
                            onPress={() => {
                                // 只重试本次列表里的失败项，调度器会复核状态并遵守网络和并发限制。
                                for (const { item } of tasks)
                                    download.retry(item);
                            }}
                        >
                            {t('downloadManager.retryAll')}
                        </Button>
                    </ContentColumn>
                ) : null
            }
            empty={{
                icon: 'download',
                title: t(`downloadManager.empty.${filter}`),
            }}
            // 任务会随状态在面之间进出，锚定可见项反而会在重排后跳位
            maintainVisibleContentPosition={false}
            contentContainerStyle={contentContainerStyle}
        />
    );
}

const keyOf = (record: ActiveDownloadRecord) => record.mediaKey;
