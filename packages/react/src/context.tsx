/**
 * Connects the components to a server. Wrap them in a MilitaryProvider with a client from @military/client and the
 * server's vocabulary (see `loadVocabulary` there); the editors also need a PlanContext (see plan.ts) that says which
 * plan items the reader can see.
 */
import { type ApiClient, type Channel, type Collaborator, type LiveClient, RequestError, collaborators } from '@military/client';
import type { Vocabulary } from '@military/domain';
import { type DependencyList, type ReactNode, createContext, useCallback, useContext, useEffect, useReducer, useState } from 'react';

const ClientContext = createContext<ApiClient | null>(null);
const LiveContext = createContext<LiveClient | null>(null);
const VocabularyContext = createContext<Vocabulary | null>(null);

/** Gives the components below it the API client, the server's vocabulary and, for editing, a started LiveClient. */
export function MilitaryProvider({ client, vocabulary, live, children }: {
  client: ApiClient;
  vocabulary: Vocabulary;
  live?: LiveClient | undefined;
  children: ReactNode;
}) {
  return (
    <ClientContext value={client}>
      <VocabularyContext value={vocabulary}>
        <LiveContext value={live ?? null}>{children}</LiveContext>
      </VocabularyContext>
    </ClientContext>
  );
}

/** The terms the server uses: its levels, item types, relationships, processes and templates. */
export function useVocabulary(): Vocabulary {
  const vocabulary = useContext(VocabularyContext);
  if (!vocabulary) throw new Error('useVocabulary needs a MilitaryProvider');
  return vocabulary;
}

export function useClient(): ApiClient {
  const client = useContext(ClientContext);
  if (!client) throw new Error('Wrap the component in a MilitaryProvider');
  return client;
}

export function useLive(): LiveClient {
  const live = useContext(LiveContext);
  if (!live) throw new Error('Give the MilitaryProvider a LiveClient to edit content');
  return live;
}

/** Opens content for live editing while the component is mounted. Re-renders when anything about it changes. */
export function useChannel(id: string): Channel | undefined {
  const live = useLive();
  const [channel, setChannel] = useState<Channel>();
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const opened = live.open(id);
    opened.listeners.add(refresh);
    setChannel(opened);
    return () => {
      opened.listeners.delete(refresh);
      live.close(opened);
      setChannel(undefined);
    };
  }, [live, id]);
  return channel;
}

/** The other people with the content open. */
export function useCollaborators(channel: Channel): Collaborator[] {
  const [people, setPeople] = useState<Collaborator[]>([]);
  useEffect(() => {
    const read = () => setPeople(collaborators(channel));
    read();
    channel.awareness.on('change', read);
    return () => channel.awareness.off('change', read);
  }, [channel]);
  return people;
}

/**
 * Loads data and ignores responses that arrive after the inputs changed.
 * A failed refresh keeps what is already shown, because unmounting an open editor would discard edits that
 * have not been sent. If the server says access is gone, the data is dropped.
 */
export function useLoad<T>(load: () => Promise<T>, deps: DependencyList) {
  const [state, setState] = useState<{ data?: T; error?: string }>({});
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let current = true;
    load().then(
      (data) => current && setState({ data }),
      (error: Error) => {
        const refused = error instanceof RequestError && error.status < 500;
        if (current) setState((s) => ({ error: error.message, ...(!refused && s.data !== undefined && { data: s.data }) }));
      },
    );
    return () => {
      current = false;
    };
  }, [...deps, version]);
  return { ...state, reload: useCallback(() => setVersion((v) => v + 1), []) };
}
