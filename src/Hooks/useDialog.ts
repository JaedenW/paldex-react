import React from 'react';

let openDialogs = 0;
let overflow = '';

/**
 * What a dialog drawn outside #root needs while it is open: Escape closes it,
 * the page behind can't be reached (so Tab stays in the dialog), and focus goes
 * back to where it was afterwards.
 */
export function useDialog(onClose: () => void) {
  // read while rendering, before anything in the dialog takes focus
  const [opener] = React.useState(() => document.activeElement);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  React.useEffect(() => {
    const root = document.getElementById('root');
    if (openDialogs++ === 0) {
      overflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden'; // the page behind stays put
    }
    if (root) root.inert = true;
    return () => {
      openDialogs--;
      if (openDialogs > 0) return; // another dialog took over
      document.body.style.overflow = overflow;
      if (root) root.inert = false;
      // opened from the phone menu, which has closed since: back to its button
      const target = opener?.isConnected
        ? opener
        : document.querySelector('#root [aria-haspopup="dialog"]');
      if (target instanceof HTMLElement) target.focus({ preventScroll: true });
    };
  }, [opener]);
}
