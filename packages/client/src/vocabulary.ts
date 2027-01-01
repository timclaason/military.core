import type { Vocabulary as VocabularyData } from '@military/api/responses';
import { type Vocabulary, defineVocabulary } from '@military/domain';
import type { ApiClient } from './http.ts';

/** Fetches the server's vocabulary, with its lookups, for MilitaryProvider and for marking and access checks. */
export async function loadVocabulary(client: ApiClient): Promise<Vocabulary> {
  return defineVocabulary(await client.request<VocabularyData>('GET', '/vocabulary'));
}
