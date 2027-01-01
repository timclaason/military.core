/**
 * Prints a vocabulary as JSON, to start a VOCABULARY_FILE from: the military one, or with a file argument, that
 * file after checking it. `npm run -s vocabulary > vocabulary.json`, or `npm run -s vocabulary -- vocabulary.json`.
 */
import { MILITARY } from '@military/domain';
import { vocabularyFromEnv } from './config.ts';

const file = process.argv[2];
const vocabulary = file ? vocabularyFromEnv({ VOCABULARY_FILE: file }) : MILITARY;
process.stdout.write(`${JSON.stringify(vocabulary, null, 2)}\n`);
