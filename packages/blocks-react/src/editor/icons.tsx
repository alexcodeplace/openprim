import type { ReactNode } from 'react'

/* Our own icons, on a grid of 20. They take the color of the words beside them. */

export const icon = (lines: ReactNode, flips = false) => function Icon() {
  return (
    <svg className="blocks-icon" data-flips={flips || undefined} viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {lines}
    </svg>
  )
}

export const AddIcon = icon(<path d="M10 4v12M4 10h12" />)
export const UndoIcon = icon(<path d="M7 4 3.5 7.5 7 11M4 7.5h7.5a4.5 4.5 0 0 1 0 9H8" />, true)
export const RedoIcon = icon(<path d="m13 4 3.5 3.5L13 11m3-3.5H8.5a4.5 4.5 0 0 0 0 9H12" />, true)
export const OverviewIcon = icon(<path d="M3 5h9M6.5 10H15M6.5 15H17" />, true)
export const SettingsIcon = icon(<path d="M3 6h7m4 0h3M3 14h3m4 0h7M12 4v4M8 12v4" />)
export const CodeIcon = icon(<path d="m7 6-4 4 4 4m6-8 4 4-4 4" />)
export const KeysIcon = icon(<><rect x="2.5" y="5" width="15" height="10" rx="1.5" /><path d="M5.5 8h.01M8.5 8h.01M11.5 8h.01M14.5 8h.01M7 12h6" /></>)
export const CloseIcon = icon(<path d="m5 5 10 10M15 5 5 15" />)
export const GripIcon = icon(<path strokeWidth="2.25" d="M7.5 5h.01M12.5 5h.01M7.5 10h.01M12.5 10h.01M7.5 15h.01M12.5 15h.01" />)
export const UpIcon = icon(<path d="m5 12 5-5 5 5" />)
export const DownIcon = icon(<path d="m5 8 5 5 5-5" />)
export const MoreIcon = icon(<path strokeWidth="2.25" d="M10 4.5h.01M10 10h.01M10 15.5h.01" />)
export const AroundIcon = icon(<><rect x="3" y="3" width="14" height="14" rx="2" strokeDasharray="2.5 2.5" /><rect x="7" y="7" width="6" height="6" rx="1" /></>)
export const BoldIcon = icon(<path strokeWidth="2.25" d="M6 4h4.5a3 3 0 0 1 0 6H6zm0 6h5.5a3 3 0 0 1 0 6H6z" />)
export const ItalicIcon = icon(<path d="M8.5 4H14M6 16h5.5M11.5 4l-3 12" />)
export const LinkIcon = icon(<path d="m8.5 11.5 3-3M9 6l1.5-1.5a3.2 3.2 0 0 1 4.6 4.6L13.5 10.5M11 14l-1.5 1.5a3.2 3.2 0 0 1-4.6-4.6L6.5 9.5" />)
export const FormattingIcon = icon(<path d="M4 15 8 5l4 10M5.3 12h5.4M14 13l1.5 2 1.5-2" />)
export const ClosedIcon = icon(<><rect x="4" y="9" width="12" height="8" rx="1.5" /><path d="M7 9V6.5a3 3 0 0 1 6 0V9" /></>)
export const HiddenIcon = icon(<path d="M3 10s2.5-4.5 7-4.5S17 10 17 10s-2.5 4.5-7 4.5S3 10 3 10ZM4 16 16 4" />)
export const OpenIcon = icon(<path d="m8 5 5 5-5 5" />, true)
export const PatternIcon = icon(<><rect x="3" y="3" width="6" height="14" rx="1" /><rect x="12" y="3" width="5" height="5.5" rx="1" /><rect x="12" y="11.5" width="5" height="5.5" rx="1" /></>)
export const AlignIcon = icon(<><path d="M3 4h14M3 16h14" /><rect x="6" y="7.5" width="8" height="5" rx="1" /></>)
export const TextLeftIcon = icon(<path d="M3 5h14M3 10h8M3 15h11" />)
export const TextCenterIcon = icon(<path d="M3 5h14M6 10h8M4.5 15h11" />)
export const TextRightIcon = icon(<path d="M3 5h14M9 10h8M6 15h11" />)
