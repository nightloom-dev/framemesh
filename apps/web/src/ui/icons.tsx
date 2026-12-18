// 16×16 outline icons: in-house, no library (ADR-0007). Color is currentColor; hidden from screen readers.
import type { ReactNode } from 'react';

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

export const CopyIcon = () => <Icon><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" /></Icon>;
export const CheckIcon = () => <Icon><path d="M3 8.5l3.2 3.2L13 4.5" /></Icon>;
export const CloseIcon = () => <Icon><path d="M4 4l8 8M12 4l-8 8" /></Icon>;
export const DownloadIcon = () => <Icon><path d="M8 2.5v8M4.5 7.5L8 11l3.5-3.5M3 13.5h10" /></Icon>;
export const UploadIcon = () => <Icon><path d="M8 11V3M4.5 6L8 2.5 11.5 6M3 13.5h10" /></Icon>;
export const ExternalIcon = () => <Icon><path d="M6.5 3.5h-2a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1v-2M9.5 3.5h3v3M12.5 3.5L7.5 8.5" /></Icon>;
export const WarningIcon = () => <Icon><path d="M8 2.5L14 13H2L8 2.5zM8 6.5v3M8 11.4v.1" /></Icon>;
