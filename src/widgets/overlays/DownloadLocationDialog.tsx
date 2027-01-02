import { Platform, ScrollView, StyleSheet, View } from 'react-native';

import { defineDialog, showToast } from '@/components/overlay';
import { Button } from '@/components/ui/Button';
import { Text } from '@/components/ui/Text';
import { space } from '@/design';
import { useT } from '@/i18n';
import { copyText } from '@/infra/clipboard';
import { shareFile } from '@/infra/share';

import type { OverlayProps } from '@/components/overlay';

interface DownloadLocation {
    kind: 'directory' | 'file';
    path: string;
}

function DownloadLocationDialog({
    payload: { kind, path },
    close,
}: OverlayProps<DownloadLocation, void>) {
    const t = useT();
    const ios = Platform.OS === 'ios';
    const failed = () =>
        showToast(t('feedback.operationFailed'), { type: 'error' });

    return (
        <View style={styles.body}>
            <Text size="xl" weight="bold">
                {t(`downloadLocationDialog.${kind}`)}
            </Text>
            <ScrollView style={styles.scroll} bounces={false}>
                <Text selectable>{path}</Text>
                {ios ? (
                    <Text color="textSecondary" size="sm" style={styles.hint}>
                        {t(`downloadLocationDialog.${kind}Hint`)}
                    </Text>
                ) : null}
            </ScrollView>
            <View style={styles.actions}>
                <Button variant="ghost" tone="neutral" onPress={() => close()}>
                    {t('common.close')}
                </Button>
                <Button
                    variant="soft"
                    onPress={() =>
                        copyText(path).then(
                            () =>
                                showToast(t('feedback.copied'), {
                                    type: 'success',
                                }),
                            failed,
                        )
                    }
                >
                    {t('downloadLocationDialog.copyPath')}
                </Button>
                {ios && kind === 'file' ? (
                    <Button
                        onPress={() => {
                            close();
                            shareFile(path).catch(failed);
                        }}
                    >
                        {t('downloadLocationDialog.exportFile')}
                    </Button>
                ) : null}
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    body: { flexShrink: 1, gap: space.md },
    scroll: { flexShrink: 1, flexGrow: 0 },
    hint: { marginTop: space.md },
    actions: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'flex-end',
        gap: space.sm,
    },
});

const showDownloadLocationDialog = defineDialog(DownloadLocationDialog);

export { showDownloadLocationDialog };
