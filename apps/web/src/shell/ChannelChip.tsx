import { useEffect, useRef, useState } from 'react';
import { explorerTxUrl } from '../api.ts';
import { formatCkb, formatCkbShort, shortHex } from '../format.ts';
import { useNetwork } from '../network.tsx';
import { channelPopover } from '../ui/channel.ts';
import { hubFee } from '../ui/topology.ts';
import { CopyButton } from '../ui/CopyButton.tsx';
import { ExternalIcon } from '../ui/icons.tsx';

/** Чип Channel: баланс Artist; по клику поповер со сторонами канала. Закрывается кликом вне и Esc. Без Top up и Close channel: их у продукта нет. */
export function ChannelChip() {
  const { network } = useNetwork();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const info = channelPopover(network);
  const fee = network ? hubFee(network) : null;
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  const tx = info && network ? explorerTxUrl(network.explorer_tx_url, info.fundingTx) : null;
  return (
    <div className="channel-chip" ref={box}>
      <button type="button" data-testid="channel-chip" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)}>
        <span className="muted">Channel</span>{' '}
        <span data-testid="artist-balance" className="num" title={info ? `${formatCkb(info.yours)} CKB` : undefined}>{info ? formatCkbShort(info.yours) : '—'}</span> CKB
      </button>
      {open && (
        <div className="channel-pop" role="dialog" aria-label="Artist channel" data-testid="channel-popover">
          {!info ? (
            <p className="muted">The stand reports no Artist channel.</p>
          ) : (
            <>
              <div className="channel-sides num">
                <span><span className="muted">Your side</span><b>{formatCkb(info.yours)} CKB</b></span>
                <span><span className="muted">Hub side</span><b>{formatCkb(info.hub)} CKB</b></span>
              </div>
              <div className="channel-bar" aria-hidden="true"><div style={{ width: `${info.share}%` }} /></div>
              <dl>
                <dt>Capacity</dt><dd className="num">{formatCkb(info.capacity)} CKB</dd>
                <dt>Hub fee</dt><dd className="num">{fee ? `${fee}, taken inside the route` : '—'}</dd>
                <dt>Node</dt>
                <dd>{info.nodeId ? <><span className="num" title={info.nodeId}>{shortHex(info.nodeId)}</span><CopyButton value={info.nodeId} label="Copy the node id" /></> : '—'}</dd>
                <dt>Funding tx</dt>
                <dd>{tx ? <a href={tx} target="_blank" rel="noreferrer" className="num">{shortHex(info.fundingTx)} <ExternalIcon /></a> : <span className="num">{shortHex(info.fundingTx)}</span>}</dd>
              </dl>
              <a href="/network">Nodes, channels and workers: Fleet &amp; Network</a>
            </>
          )}
        </div>
      )}
    </div>
  );
}
