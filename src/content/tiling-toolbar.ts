// @ts-nocheck
/** Tiling gives the transcript the height of Babel's toolbar (track select, transport, undo,
 * errors, Save, Submit). When Babel renders its Diff View row above the waveform, a row that is
 * otherwise nearly empty, the toolbar is shown there instead of above the transcript.
 *
 * The toolbar stays Babel's own element, rendered by Babel's panel: it is portalled into a node
 * Helper owns, and that node is put in the Diff View row or back in the panel. Moving the node
 * never remounts the toolbar, so the buttons other code adds to it stay. */

/** Babel's Diff View row (`Diff View` / `Show answer` switch). The annotation diff row has no `assessmentPhase`. */
export function isDiffRow(props) {
  return typeof props.onToggleDiffMode === 'function' && Array.isArray(props.availableReviewActions) &&
    Object.hasOwn(props, 'assessmentPhase');
}

/** Diff View needs none of the toolbar. Practice and assessment keep it: after "Show answer"
 * their next step ("Go to Assessment", "Retry") is a toolbar button. */
export function hidesToolbar(row) {
  return Boolean(row.isDiffMode) && (row.assessmentPhase ?? null) === null;
}

/** Where the toolbar's node belongs: the Diff View row's slot when there is one, else the
 * panel. One workbench is mounted at a time. */
export function createToolbarPlacement() {
  let host = null, home = null, slot = null, hidden = false;
  const place = () => {
    if (!host) return;
    const parent = slot ?? home;
    if (parent && host.parentNode !== parent) parent.appendChild(host);
    host.hidden = hidden && parent === slot;
  };
  return {
    setHost(node) { host = node; place(); },
    setHome(node) { home = node; place(); },
    setSlot(node) { slot = node; place(); },
    setHidden(value) { hidden = value; place(); }
  };
}

export function createTilingToolbar(React, jsx, createPortal) {
  const placement = createToolbarPlacement();
  function Toolbar({ children }) {
    const node = React.useMemo(() => {
      const element = document.createElement('div');
      element.setAttribute('data-babel-tiling-toolbar', '');
      return element;
    }, []);
    React.useLayoutEffect(() => {
      placement.setHost(node);
      return () => { placement.setHost(null); node.remove(); };
    }, [node]);
    return jsx.jsxs(React.Fragment, { children: [
      jsx.jsx('div', { ref: placement.setHome, 'data-babel-tiling-toolbar-home': '' }, 'home'),
      createPortal(children, node)
    ] });
  }
  const rows = new WeakMap();
  /** The component rendered in place of Babel's row component `nativeType`. It takes Babel's
   * props as they are, so the row's fiber still carries them: the Diff View bridge
   * (native-transcription-diff.ts) finds the row by those props. Babel's component has no
   * hooks; it is called here to add the slot inside its root. */
  function topRowFor(nativeType) {
    let row = rows.get(nativeType);
    if (!row) {
      row = function TilingTopRow(props) {
        const element = nativeType(props);
        const known = React.isValidElement(element) && element.type === 'div' && Array.isArray(element.props.children);
        const hide = known && hidesToolbar(props);
        React.useLayoutEffect(() => {
          placement.setHidden(hide);
          return () => placement.setHidden(false);
        }, [hide]);
        if (!known) return element;
        return React.cloneElement(element, null, ...element.props.children,
          jsx.jsx('div', { ref: placement.setSlot, 'data-babel-tiling-toolbar-slot': '' }, 'babel-tiling-toolbar-slot'));
      };
      rows.set(nativeType, row);
    }
    return row;
  }
  return {
    topRowFor,
    /** Babel's panel is a card whose first child is a column: the toolbar, the transcript, then
     * its dialogs. A panel of another shape is returned as it is: the toolbar stays where Babel
     * put it and the startup check reports it. */
    relocate(panel) {
      const column = React.isValidElement(panel) && Array.isArray(panel.props.children) ? panel.props.children[0] : null;
      const parts = React.isValidElement(column) && column.type === 'div' && Array.isArray(column.props.children) ? column.props.children : null;
      if (!parts || parts.length < 2 || !React.isValidElement(parts[0]) || parts[0].type !== 'div') return panel;
      return React.cloneElement(panel, null,
        React.cloneElement(column, null, jsx.jsx(Toolbar, { children: parts[0] }, 'babel-tiling-toolbar'), ...parts.slice(1)),
        ...panel.props.children.slice(1));
    }
  };
}
