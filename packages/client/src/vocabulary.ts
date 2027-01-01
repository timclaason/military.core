import { routes } from '@military/api/routes';
import { type Vocabulary, defineVocabulary } from '@military/domain';
import type { ApiClient } from './http.ts';

/** Fetches the server's vocabulary, with its lookups, for MilitaryProvider and for marking and access checks. */
export async function loadVocabulary(client: ApiClient): Promise<Vocabulary> {
  return defineVocabulary(await client.call(routes.vocabulary));
}
