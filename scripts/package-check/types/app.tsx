import { createClient, LiveClient } from '@military/client';
import { MILITARY } from '@military/domain';
import { DocumentEditor, MilitaryProvider, type PendingComment, useChannel } from '@military/react';
import { lazy, Suspense } from 'react';

const MapEditor = lazy(() => import('@military/react/map'));

function Editor({ id, kind }: { id: string; kind: 'document' | 'map' }) {
  const channel = useChannel(id);
  const comment = (pending: PendingComment) => pending.cancel();
  if (!channel) return null;
  return kind === 'document' ? (
    <DocumentEditor channel={channel} onComment={comment} />
  ) : (
    <Suspense>
      <MapEditor channel={channel} userName="Ada" commented={new Set()} onComment={comment} focusCell={undefined} />
    </Suspense>
  );
}

const client = createClient();
export const App = () => (
  <MilitaryProvider client={client} vocabulary={MILITARY} live={new LiveClient({ client })}>
    <Editor id="x" kind="document" />
  </MilitaryProvider>
);
