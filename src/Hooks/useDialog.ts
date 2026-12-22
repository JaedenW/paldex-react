import React from 'react';

let openDialogs = 0;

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
    openDialogs++;
    if (root) root.inert = true;
    return () => {
      openDialogs--;
      if (openDialogs > 0) return; // another dialog took over
      if (root) root.inert = false;
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
    };
  }, [opener]);
}
