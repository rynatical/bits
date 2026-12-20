import React, { useRef, useState } from 'react';
import { Link2 } from 'lucide-react';
import { bitsApi } from '../api/client';
import { OpenInvite } from '../types';
import { useList } from '../utils/useList';
import { ConfirmDialog } from './ConfirmDialog';
import { LoadFailed, Loading } from './FormParts';
import { alreadyGoneIsFine } from './ItemMenu';
import { PullToRefresh } from './PullToRefresh';
import { Sheet } from './Sheet';

const loadInvites = async () => (await bitsApi.getOpenInvites()).invites;

/** Your invite links that still work, and a way to switch them off. */
export const OpenInvitesSheet: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { items, setItems, error, retry, refresh } = useList<OpenInvite>(loadInvites);
  const [cancelling, setCancelling] = useState<OpenInvite | 'all' | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const count = items?.length ?? 0;

  return (
    <>
      <Sheet
        tall
        title="Open invites"
        onClose={onClose}
        scrollRef={scrollRef}
        overlay={<PullToRefresh refresh={refresh} scrollRef={scrollRef} top="0px" />}
      >
        {error && !items ? (
          <LoadFailed message={error} onRetry={retry} />
        ) : !items ? (
          <Loading />
        ) : count === 0 ? (
          <div className="py-12 px-6 text-center space-y-1">
            <p className="text-[15px] font-semibold">No open invites</p>
            <p className="text-[13.5px] text-[var(--label-secondary)]">Links you make to add friends show up here.</p>
          </div>
        ) : (
          <div className="pb-4 space-y-3">
            <p className="px-1 text-[13px] leading-relaxed text-[var(--label-secondary)]">
              Anyone with one of these links can become your friend until it ends.
            </p>
            <div className="ios-card rounded-[22px] overflow-hidden divide-y divide-[var(--separator)]">
              {items.map((invite) => (
                <div key={invite.code} className="min-h-16 pl-4 pr-2.5 py-2 flex items-center gap-3">
                  <Link2 className="w-5 h-5 shrink-0 text-[var(--warm-accent)]" aria-hidden />
                  <div className="flex-1 min-w-0">
                    <p className="text-[14.5px] font-semibold truncate">Made {madeOn(invite)}</p>
                    <p className="text-[12.5px] text-[var(--label-secondary)]">
                      {usedBy(invite)} · ends {timeLeft(invite.expiresAt)}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label={`Cancel the invite made ${madeOn(invite)}`}
                    onClick={() => setCancelling(invite)}
                    className="shrink-0 h-11 px-3 text-[13.5px] font-semibold text-[var(--danger)] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              ))}
            </div>
            {count > 1 && (
              <button
                type="button"
                onClick={() => setCancelling('all')}
                className="w-full h-11 text-[14px] font-semibold text-[var(--danger)] cursor-pointer"
              >
                Cancel all
              </button>
            )}
          </div>
        )}
      </Sheet>
      {cancelling && (
        <ConfirmDialog
          title={cancelling === 'all' ? 'Cancel all invites?' : 'Cancel this invite?'}
          text={
            cancelling === 'all'
              ? `The links stop working. ${losePlace(items ?? [])}People who already used them stay your friends.`
              : `The link stops working. ${losePlace([cancelling])}People who already used it stay your friends.`
          }
          confirmLabel={cancelling === 'all' ? `Cancel ${count} invites` : 'Cancel invite'}
          cancelLabel="Keep"
          onConfirm={async () => {
            if (cancelling === 'all') {
              await bitsApi.cancelAllInvites();
              setItems([]);
            } else {
              await alreadyGoneIsFine(bitsApi.cancelInvite(cancelling.code));
              setItems((list) => list?.filter((i) => i.code !== cancelling.code) ?? null);
            }
          }}
          onClose={() => setCancelling(null)}
        />
      )}
    </>
  );
};

const people = (count: number) => (count === 1 ? '1 person' : `${count} people`);

/** What the end of these invites means for those who have not joined yet. Empty when nobody waits. */
export function losePlace(invites: OpenInvite[]): string {
  const waiting = invites.reduce((sum, invite) => sum + invite.waiting, 0);
  if (waiting === 0) return '';
  const link = invites.length === 1 ? 'it' : 'them';
  return `${people(waiting)} ${waiting === 1 ? 'is' : 'are'} waiting to join with ${link} and ${
    waiting === 1 ? 'loses' : 'lose'
  } their place. `;
}

function usedBy({ uses, waiting }: OpenInvite): string {
  if (uses === 0) return waiting === 0 ? 'Not used yet' : `${people(waiting)} waiting to join`;
  return `Used by ${people(uses)}${waiting === 0 ? '' : `, ${waiting} waiting to join`}`;
}

const madeOn = (invite: OpenInvite) =>
  new Date(invite.createdAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });

function timeLeft(until: number): string {
  const days = Math.round((until - Date.now()) / 86_400_000);
  if (days >= 2) return `in ${days} days`;
  return days === 1 ? 'tomorrow' : 'today';
}
