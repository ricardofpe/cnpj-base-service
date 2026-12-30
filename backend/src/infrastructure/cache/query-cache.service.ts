import { Injectable } from '@nestjs/common';
import { LRUCache } from 'lru-cache';

export type CacheNamespace = 'search' | 'detail' | 'facets';










@Injectable()
export class QueryCacheService {
  private readonly stores: Record<CacheNamespace, LRUCache<string, Record<string, unknown>>>;
  private readonly inflight = new Map<string, Promise<unknown>>();
  private hits = 0;
  private misses = 0;

  constructor() {
    this.stores = {
      search: new LRUCache<string, Record<string, unknown>>({
        max: 500,
        ttl: 180_000,
      }),
      detail: new LRUCache<string, Record<string, unknown>>({
        max: 1_000,
        ttl: 180_000,
      }),
      facets: new LRUCache<string, Record<string, unknown>>({
        max: 64,
        ttl: 15 * 60_000,
      }),
    };
  }

  



  async getOrSet<T>(
    namespace: CacheNamespace,
    key: string,
    loader: () => Promise<T>,
  ): Promise<T> {
    const store = this.stores[namespace];
    const cached = store.get(key);
    if (cached !== undefined) {
      this.hits += 1;
      return cached.value as T;
    }

    const inflightKey = `${namespace}:${key}`;
    const existing = this.inflight.get(inflightKey);
    if (existing) {
      this.hits += 1;
      return existing as Promise<T>;
    }

    this.misses += 1;
    const promise = loader()
      .then((value) => {
        store.set(key, { value });
        return value;
      })
      .finally(() => {
        this.inflight.delete(inflightKey);
      });

    this.inflight.set(inflightKey, promise);
    return promise;
  }

  invalidateCnpj(cnpj: string): void {
    const clean = (cnpj || '').replace(/\D/g, '');
    if (clean) {
      this.stores.detail.delete(`cnpj:${clean}`);
    }
    this.stores.search.clear();
  }

  invalidateAccountant(id?: number): void {
    if (typeof id === 'number') {
      this.stores.detail.delete(`accountant:${id}`);
    } else {
      this.stores.detail.clear();
    }
    this.stores.search.clear();
  }

  invalidateAll(): void {
    this.stores.search.clear();
    this.stores.detail.clear();
    this.stores.facets.clear();
  }

  getStats(): {
    hits: number;
    misses: number;
    hitRate: number;
    sizes: Record<CacheNamespace, number>;
    inflight: number;
  } {
    const total = this.hits + this.misses;
    return {
      hits: this.hits,
      misses: this.misses,
      hitRate: total > 0 ? Number((this.hits / total).toFixed(3)) : 0,
      sizes: {
        search: this.stores.search.size,
        detail: this.stores.detail.size,
        facets: this.stores.facets.size,
      },
      inflight: this.inflight.size,
    };
  }
}
