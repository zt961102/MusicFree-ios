import { withTimeout } from '@/infra/timer';
import { normalizeMatchText, similarSearchTitle } from '@/utils/media';

import { resolveDownloadSource } from './source';

import type { DownloadFailureReason } from './failure';
import type { ActiveDownloadRecord, DownloadSource } from './types';
import type { ReuseCheck } from '../downloaded/reuse';
import type { IConfig } from '@/core/config';
import type { IPluginManager, Plugin } from '@/core/plugin';
import type { MediaRef, MusicItem, QualityKey } from '@/types';

interface SourceAttempt {
    enqueuedAt: number;
    skipped: Set<string>;
    platform: string;
    failure?: DownloadFailureReason;
}

// 一轮解析仍限时 30 秒。有后续插件时才为它们留出时间。
const RESOLVE_TIMEOUT_MS = 30000;
const PLUGIN_TIMEOUT_MS = 10000;

/** 下载会长期保留原歌曲的身份，不能把同名翻唱或模糊命中当作原曲落盘。 */
async function findMatch(plugin: Plugin, item: MusicItem) {
    const title = similarSearchTitle(item);
    const artist = normalizeMatchText(item.artist);
    if (!title || !artist) return;
    const titles = [normalizeMatchText(title), normalizeMatchText(item.title)];
    const result = await plugin.methods.search(title, 1, 'music');
    return result.data.find(
        candidate =>
            candidate?.id &&
            candidate.platform === plugin.platform &&
            normalizeMatchText(candidate.artist) === artist &&
            !!normalizeMatchText(candidate.title) &&
            titles.includes(normalizeMatchText(candidate.title)),
    );
}

/**
 * 每次手动重试都从首选插件开始。原生报音源错误时记下已试插件，交回调度排队，
 * 继续遵守 Wi-Fi、任务间隔和并发限制。暂停不消耗插件，断点依然由 contentKey 区分。
 */
class DownloadSources {
    readonly #attempts = new Map<string, SourceAttempt>();
    readonly #plugins: IPluginManager;
    readonly #config: IConfig;
    readonly #downloadedQuality: (ref: MediaRef) => QualityKey | undefined;

    readonly #reuse?: ReuseCheck;

    constructor(
        plugins: IPluginManager,
        config: IConfig,
        downloadedQuality: (ref: MediaRef) => QualityKey | undefined,
        reuse?: ReuseCheck,
    ) {
        this.#plugins = plugins;
        this.#reuse = reuse;
        this.#config = config;
        this.#downloadedQuality = downloadedQuality;
    }

    clear(key: string) {
        this.#attempts.delete(key);
    }

    #enabled() {
        return (
            this.#config.get('basic.tryChangeSourceWhenDownloadFail') === true
        );
    }

    #alternatives(item: ActiveDownloadRecord['item']) {
        if (
            !similarSearchTitle(item as MusicItem) ||
            !normalizeMatchText(item.artist)
        )
            return [];
        return this.#plugins
            .getSearchablePlugins('music')
            .filter(plugin => plugin.supportedMethods.has('getMediaSource'));
    }

    /** 只在下载地址或传输失败时换源，权限和磁盘错误直接报给用户。 */
    tryNext(
        record: ActiveDownloadRecord,
        failure: DownloadFailureReason,
    ): boolean {
        const attempt = this.#attempts.get(record.mediaKey);
        if (
            !attempt ||
            attempt.enqueuedAt !== record.enqueuedAt ||
            record.state !== 'downloading' ||
            !this.#enabled() ||
            (failure !== 'sourceUnavailable' &&
                failure !== 'server' &&
                failure !== 'network')
        ) {
            return false;
        }
        attempt.skipped.add(attempt.platform);
        attempt.failure = failure;
        return this.#alternatives(record.item).some(
            p => !attempt.skipped.has(p.platform),
        );
    }

    async resolve(
        record: ActiveDownloadRecord,
        canContinue: () => boolean,
    ): Promise<
        | { source: DownloadSource; platform: string; matchedId?: string }
        | { failure: DownloadFailureReason }
        | { reused: true }
    > {
        const { item, mediaKey, enqueuedAt, requestedQuality } = record;
        const local = await this.#reuse?.(record).catch(() => undefined);
        if (local && !('ownedQuality' in local)) return local;
        const ownedQuality =
            this.#downloadedQuality(item) ?? local?.ownedQuality;
        const primary = this.#plugins.pickSourcePlugin(item);
        const direction =
            this.#config.get('basic.downloadQualityOrder') ?? 'asc';
        const enabled = this.#enabled();
        const previous = enabled ? this.#attempts.get(mediaKey) : undefined;
        const attempt =
            previous?.enqueuedAt === enqueuedAt ? previous : undefined;
        const skipped = new Set(attempt?.skipped);
        const deadline = Date.now() + RESOLVE_TIMEOUT_MS;
        const candidates = enabled
            ? this.#alternatives(item).filter(
                  p =>
                      p.platform !== primary?.platform &&
                      !skipped.has(p.platform),
              )
            : [];
        if (primary && !skipped.has(primary.platform))
            candidates.unshift(primary);

        for (const plugin of candidates) {
            const search = plugin !== primary;
            const remaining = deadline - Date.now();
            if (
                remaining <= 0 ||
                !canContinue() ||
                (search && !this.#enabled())
            )
                break;
            if (search && !this.#plugins.isEnabled(plugin.platform)) continue;
            // 单个插件超时后，不让迟到的搜索或音质回退再发起下一次请求。
            let active = true;
            const live = () =>
                active && canContinue() && (!search || this.#enabled());
            const resolve = async () => {
                const match = search
                    ? await findMatch(plugin, item as MusicItem)
                    : item;
                if (!match || !live()) return null;
                const source = await resolveDownloadSource(
                    plugin,
                    match,
                    requestedQuality,
                    direction,
                    live,
                    ownedQuality,
                );
                return source
                    ? {
                          source,
                          platform: plugin.platform,
                          matchedId: search ? match.id : undefined,
                      }
                    : null;
            };
            const timeout =
                plugin !== candidates.at(-1)
                    ? Math.min(remaining, PLUGIN_TIMEOUT_MS)
                    : remaining;
            const selected = await withTimeout(resolve(), timeout).catch(
                () => null,
            );
            const usable = live();
            active = false;
            if (!usable) break;
            if (!selected) {
                skipped.add(plugin.platform);
                continue;
            }
            const platform = plugin.platform;
            if (enabled)
                this.#attempts.set(mediaKey, { enqueuedAt, skipped, platform });
            return selected;
        }
        return { failure: attempt?.failure ?? 'sourceUnavailable' };
    }
}

export { DownloadSources };
