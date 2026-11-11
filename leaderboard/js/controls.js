/* Tom Select owns menu rendering, keyboard navigation, labels, and focus. */
function syncSelect(select) {
    const value = select.value, disabled = select.disabled;
    if (!select.tomselect) {
        new BBUI.TomSelect(select, {
            create: false,
            onDelete: () => false,
            controlInput: null,
            maxOptions: null,
            closeAfterSelect: true,
            dropdownParent: 'body',
            wrapperClass: 'ts-wrapper benchmark-select',
            dropdownClass: 'ts-dropdown benchmark-select-menu',
        });
        select.setAttribute('aria-hidden', 'true');
        const description = select.getAttribute('aria-describedby');
        if (description) select.tomselect.control.setAttribute('aria-describedby', description);
        const title = select.getAttribute('title');
        if (title) select.tomselect.control.setAttribute('title', title);
    } else {
        const control = select.tomselect;
        control.clear(true);
        control.clearOptions();
        control.clearOptionGroups();
        control.sync();
        control.setValue(value, true);
    }
    if (disabled) select.tomselect.disable(); else select.tomselect.enable();
}
