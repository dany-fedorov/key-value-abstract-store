import type {
  KvasPath,
  KvasSyncOrPromiseResult,
  KvasTypeParameters,
  KvasValueType,
} from '@core/kvas-types';
import { KvasError } from '@core/kvas-errors';
import type { KvasMapOperationsToObjectResult } from '@core/kvas-map-operations';

export type KvasProp<KTP extends KvasTypeParameters, KM = KvasMap<KTP>> = {
  path: KvasPath<KTP['Key']>;
  type: KvasValueType | undefined;
  value: KTP['PrimitiveValue'] | KM | undefined;
};

export type KvasMapGetKeyResult<
  KTP extends KvasTypeParameters,
  KM = KvasMap<KTP>,
> = {
  type: KvasValueType | undefined;
  value: KTP['PrimitiveValue'] | KM | undefined;
};

export type KvasMapSetKeyResult = {
  [key: string]: never;
};

export type KvasMapPushResult<KTP extends KvasTypeParameters> = {
  key: KTP['Key'];
};

export type KvasMapDeleteKeyResult = {
  found?: boolean;
};

export type KvasMapEntry<KTP extends KvasTypeParameters> = {
  key: KTP['Key'];
  value: KTP['PrimitiveValue'] | KvasMap<KTP>;
};

export abstract class KvasMap<KTP extends KvasTypeParameters> {
  abstract getKey(
    key: KTP['Key'],
  ): KvasSyncOrPromiseResult<KvasMapGetKeyResult<KTP>>;

  abstract setKey(
    key: KTP['Key'],
    value: KTP['PrimitiveValue'] | KvasMap<KTP>,
  ): KvasSyncOrPromiseResult<KvasMapSetKeyResult>;

  abstract deleteKey(
    key: KTP['Key'],
  ): KvasSyncOrPromiseResult<KvasMapDeleteKeyResult>;

  abstract listKeys(): KvasSyncOrPromiseResult<KTP['Key'][]>;

  abstract push(
    value: KTP['PrimitiveValue'] | KvasMap<KTP>,
    key?: KTP['Key'],
  ): KvasSyncOrPromiseResult<KvasMapPushResult<KTP>>;

  listEntries(): KvasSyncOrPromiseResult<KvasMapEntry<KTP>[]> {
    const addEntry = (
      entries: KvasMapEntry<KTP>[],
      key: KTP['Key'],
      result: KvasMapGetKeyResult<KTP>,
    ) => {
      if (result.type === undefined) return;
      entries.push({ key, value: result.value as KvasMapEntry<KTP>['value'] });
    };
    const sync = (): KvasMapEntry<KTP>[] => {
      const listed = this.listKeys();
      if (!listed.sync)
        throw new KvasError('This map cannot list keys synchronously');
      const entries: KvasMapEntry<KTP>[] = [];
      for (const key of listed.sync()) {
        const lookup = this.getKey(key);
        if (!lookup.sync)
          throw new KvasError('This map cannot read entries synchronously');
        addEntry(entries, key, lookup.sync());
      }
      return entries;
    };
    const promise = async (): Promise<KvasMapEntry<KTP>[]> => {
      const entries: KvasMapEntry<KTP>[] = [];
      for (const key of await this.listKeys().promise()) {
        addEntry(entries, key, await this.getKey(key).promise());
      }
      return entries;
    };
    return {
      sync,
      promise,
    };
  }
}

export type KvasEMapMixin<JSO> = {
  toJSO(): KvasSyncOrPromiseResult<KvasMapOperationsToObjectResult<JSO>>;
};

export type KvasEMap<KM extends KvasMap<any>, JSO> = KM & KvasEMapMixin<JSO>;

export type KvasEMapSyncMixin<JSO> = {
  toJSO(): KvasMapOperationsToObjectResult<JSO>;
};

export type KvasEMapSync<KM extends KvasMap<any>, JSO> = KM &
  KvasEMapSyncMixin<JSO>;

export type KvasEMapAsyncMixin<JSO> = {
  toJSO(): Promise<KvasMapOperationsToObjectResult<JSO>>;
};

export type KvasEMapAsync<KM extends KvasMap<any>, JSO> = KM &
  KvasEMapAsyncMixin<JSO>;
