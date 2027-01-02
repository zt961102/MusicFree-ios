import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { FlatList } from 'react-native-gesture-handler';

import { definePanel, showToast } from '@/components/overlay';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { Text } from '@/components/ui/Text';
import { downloadCleanup } from '@/core/download';
import { localMusic } from '@/core/localMusic';
import { space } from '@/design';
import { useT } from '@/i18n';
import { formatFileSize } from '@/utils/number';
import { showConfirmDialog } from '@/widgets/overlays/ConfirmDialog';

import type { OverlayProps } from '@/components/overlay';
import type { CleanupItem, CleanupPreview } from '@/core/download';

function DownloadCleanupPanel({ close }: OverlayProps<void>) {
    const t = useT();
    const [preview, setPreview] = useState<CleanupPreview>();
    const [selected, setSelected] = useState(new Set<string>());
    const [failed, setFailed] = useState(false);
    const [busy, setBusy] = useState(false);
    const submitting = useRef(false);

    useEffect(() => {
        const controller = new AbortController();
        downloadCleanup.scan(controller.signal).then(
            result => {
                if (controller.signal.aborted) return;
                setSelected(
                    new Set(
                        result.items
                            .filter(row => row.kind !== 'quality')
                            .map(row => row.file.path),
                    ),
                );
                setPreview(result);
            },
            () => {
                if (!controller.signal.aborted) setFailed(true);
            },
        );
        return () => controller.abort();
    }, []);

    const count = selected.size;
    const size = formatFileSize(
        preview?.items.reduce(
            (total, { file }) =>
                total + (selected.has(file.path) ? file.size : 0),
            0,
        ) ?? 0,
    );

    const clean = async () => {
        if (!preview || !count || submitting.current) return;
        submitting.current = true;
        setBusy(true);
        try {
            const ok = await showConfirmDialog({
                title: t('downloadCleanupPanel.confirm'),
                message: t('downloadCleanupPanel.message', { count, size }),
                confirmText: t('common.delete'),
                danger: true,
            });
            if (!ok) return;
            if ((await localMusic.requestFileWriteAccess()) !== 'granted') {
                showToast(t('downloadManager.failure.permission'), {
                    type: 'error',
                });
                return;
            }
            const result = await preview.apply(selected);
            close();
            showToast(
                t('downloadCleanupPanel.result', {
                    cleaned: result.cleaned,
                    size: formatFileSize(result.bytes),
                    skipped: result.skipped,
                }),
                { type: result.skipped ? 'info' : 'success' },
            );
        } catch {
            showToast(t('feedback.operationFailed'), { type: 'error' });
        } finally {
            submitting.current = false;
            setBusy(false);
        }
    };

    const row = ({ item }: { item: CleanupItem }) => {
        const { file, keep, kind } = item;
        const checked = selected.has(file.path);
        const describe = (f: CleanupItem['file']) => {
            const label = f.path.slice(preview!.root.length + 1);
            if (kind !== 'quality' || !f.quality) return label;
            const bitrate = f.tags?.bitrate;
            return [
                label,
                t(`media.quality.${f.quality}`),
                bitrate ? `${bitrate} kbps` : '',
            ]
                .filter(Boolean)
                .join(' · ');
        };
        return (
            <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked, disabled: busy }}
                disabled={busy}
                onPress={() =>
                    setSelected(prev => {
                        const next = new Set(prev);
                        if (!next.delete(file.path)) next.add(file.path);
                        return next;
                    })
                }
                style={styles.row}
            >
                <Checkbox checked={checked} />
                <View style={styles.detail}>
                    <Text weight="bold">
                        {t(`downloadCleanupPanel.${kind}`)} ·{' '}
                        {formatFileSize(file.size)}
                    </Text>
                    <Text size="sm">{describe(file)}</Text>
                    {keep ? (
                        <Text color="textSecondary" size="sm">
                            {t('downloadCleanupPanel.keep', {
                                name: describe(keep),
                            })}
                        </Text>
                    ) : null}
                </View>
            </Pressable>
        );
    };

    return (
        <View style={styles.body}>
            <Text size="xl" weight="bold">
                {t('downloadCleanupPanel.title')}
            </Text>
            {!preview || !preview.items.length ? (
                <Text color="textSecondary">
                    {failed
                        ? t('downloadCleanupPanel.failed')
                        : preview
                        ? t('downloadCleanupPanel.empty')
                        : t('downloadCleanupPanel.scanning')}
                </Text>
            ) : (
                <>
                    <Text color="textSecondary" size="sm">
                        {t('downloadCleanupPanel.hint')}
                    </Text>
                    <FlatList
                        style={styles.list}
                        data={preview.items}
                        keyExtractor={item => item.file.path}
                        renderItem={row}
                        extraData={selected}
                    />
                    <Text weight="bold">
                        {t('downloadCleanupPanel.estimate', { count, size })}
                    </Text>
                </>
            )}
            {preview?.skipped ? (
                <Text color="textSecondary" size="sm">
                    {t('downloadCleanupPanel.unreadable', {
                        count: preview.skipped,
                    })}
                </Text>
            ) : null}
            <View style={styles.actions}>
                <Button
                    variant="ghost"
                    tone="neutral"
                    disabled={busy}
                    onPress={() => close()}
                >
                    {t('common.close')}
                </Button>
                {preview?.items.length ? (
                    <Button
                        tone="danger"
                        disabled={!count}
                        loading={busy}
                        onPress={clean}
                    >
                        {t('downloadCleanupPanel.action')}
                    </Button>
                ) : null}
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    body: { flexShrink: 1, gap: space.md, paddingHorizontal: space.lg },
    list: { flexGrow: 0, flexShrink: 1 },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.md,
        paddingVertical: space.md,
    },
    detail: { flex: 1, gap: space.xs },
    actions: {
        flexDirection: 'row',
        justifyContent: 'flex-end',
        flexWrap: 'wrap',
        gap: space.sm,
    },
});

const showDownloadCleanup = definePanel(DownloadCleanupPanel);

export { showDownloadCleanup };
