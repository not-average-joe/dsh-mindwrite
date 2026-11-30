// CSS pixels unless specified otherwise. Both themes use the same layout.
const role = (light: string, dark = light) => ({ light, dark });
const alias = (name: string) => `var(--${name})`;
const space = {
  small: 4,
  regular: 8,
  medium: 12,
  large: 16,
  section: 20,
  gutter: 24,
  indent: 28,
  page: 32,
} as const;
const type = {
  aux: { size: 12, line: 18 },
  body: { size: 13, line: 20 },
  chapter: { size: 15, line: 22 },
  doc: { size: 17, line: 24, narrow: 14 },
} as const;

// Physical document measurements are independent of the editor's four UI text sizes.
export const printLayout = {
  halfPointsPerPoint: 2,
  widthMm: 210,
  heightMm: 297,
  mmPerInch: 25.4,
  pixelsPerInch: 96,
  pointsPerInch: 72,
  official: { bodyPt: 16, smallBodyPt: 14, titlePt: 22, linePt: 28, footerPt: 14 },
  standard: { bodyPt: 12, headingPt: 13, chapterPt: 15, titlePt: 18, afterPt: 6, leading: 1.5 },
  revisionTable: {
    columnPercent: 33.33,
    tablePercent: 100,
    afterTwips: 80,
    marginVerticalMm: 20,
    marginHorizontalMm: 18,
  },
  margin: {
    official: { top: 37, bottom: 35, left: 28, right: 26, footer: 17.5 },
    standard: { top: 25.4, bottom: 25.4, left: 25.4, right: 25.4, footer: 12.7 },
  },
} as const;

const host = (name: string, fallback: string) => `var(--dsw-${name}, ${fallback})`;
// Some host surfaces (especially the dark platform) are brighter than the manuscript canvas.
const tuned = (name: string, fallback: string, share: number) =>
  `color-mix(in srgb, ${host(name, fallback)} ${share}%, ${fallback})`;

/* Selection scope, shared by the soft and typeset palettes. */
const scopeColors = {
  // Feedback surfaces follow the active manuscript palette independently of the host composer.
  'mw-feedback-glass': role('color-mix(in srgb, var(--mw-popover) 90%, transparent)'),
  'mw-feedback-undo': role(
    'color-mix(in srgb, var(--mw-brand) 8%, transparent)',
    'color-mix(in srgb, var(--mw-brand) 14%, transparent)',
  ),
  'mw-feedback-undo-hover': role(
    'color-mix(in srgb, var(--mw-brand) 15%, transparent)',
    'color-mix(in srgb, var(--mw-brand) 22%, transparent)',
  ),
  'mw-feedback-error': role('color-mix(in srgb, var(--mw-popover) 86%, var(--status-conflict-bg))'),
  'mw-feedback-warn': role('color-mix(in srgb, var(--mw-popover) 86%, var(--status-pending-bg))'),
  'mw-feedback-error-border': role(
    'color-mix(in srgb, var(--status-conflict-bar) 30%, transparent)',
  ),
  'mw-feedback-warn-border': role('color-mix(in srgb, var(--status-pending-bar) 30%, transparent)'),
  'mw-structure-tint': role('color-mix(in srgb, var(--mw-brand) 5%, transparent)'),
  'mw-structure-teal': role('#167181', '#78C6CC'),
  'mw-structure-teal-bg': role('#EDF8F7', '#1B3033'),
  'mw-diff-delete': role('#A82820', '#F2A09B'),
  'mw-diff-delete-bg': role('rgba(217,60,52,.10)', 'rgba(229,100,100,.14)'),
  'mw-diff-insert': role('#1C43AE', '#AAC9FF'),
  'mw-diff-insert-bg': role('rgba(38,85,209,.10)', 'rgba(115,165,255,.15)'),
  'mw-writing-glint': role(
    'linear-gradient(90deg, transparent, var(--status-pending-bar), transparent)',
  ),
  'mw-covered-bg': role(
    'color-mix(in srgb, var(--mw-brand) 13%, var(--mw-card))',
    'color-mix(in srgb, var(--mw-brand) 21%, var(--mw-card))',
  ),
  'mw-covered-halo': role(
    'color-mix(in srgb, var(--mw-sel-bg) 88%, transparent)',
    'color-mix(in srgb, var(--mw-brand) 8%, transparent)',
  ),
  'mw-covered-rail': role('color-mix(in srgb, var(--mw-brand) 56%, var(--mw-card))'),
  'mw-readonly-bg': role('#D8DFE6', '#34383E'),
  'mw-readonly-border': role('#757D86', '#9CA1A8'),
  'mw-readonly-chip': role('#C2CCD6', '#484D54'),
  'mw-scroll-fade': role(
    'linear-gradient(to right, black calc(100% - var(--mw-space-large)), transparent)',
  ),
  'mw-danger-btn': role('#C8332B', '#D93B35'),
  'mw-danger-btn-hover': role('#B22A22', '#C5302A'),
  'mw-danger-btn-fg': role('#FFFFFF'),
  'mw-dropzone-bg': role(
    'color-mix(in srgb, var(--mw-brand) 7%, var(--mw-canvas))',
    'color-mix(in srgb, var(--mw-brand) 14%, var(--mw-canvas))',
  ),
  'mw-dropzone-card': role(
    'color-mix(in srgb, var(--mw-card) 94%, var(--mw-sel-bg))',
    'color-mix(in srgb, var(--mw-card) 92%, var(--mw-sel-bg))',
  ),
  'mw-safe-bg': role(
    'color-mix(in srgb, var(--mw-brand) 8%, var(--mw-surface))',
    'color-mix(in srgb, var(--mw-brand) 16%, var(--mw-surface))',
  ),
  'mw-safe-border': role(
    'color-mix(in srgb, var(--mw-brand) 28%, transparent)',
    'color-mix(in srgb, var(--mw-brand) 38%, transparent)',
  ),
  'mw-pending-border': role(
    'color-mix(in srgb, var(--status-pending-bar) 35%, transparent)',
    'color-mix(in srgb, var(--status-pending-bar) 45%, transparent)',
  ),
};
const softColors = {
  ...scopeColors,
  'mw-surface': role(host('alias-bg-base', '#FFFFFF'), tuned('alias-bg-base', '#1C1D21', 20)),
  'mw-canvas': role(
    tuned('alias-bg-module-platform', '#F7F8FA', 20),
    tuned('alias-bg-module-platform', '#151517', 10),
  ),
  'mw-card': role(host('alias-bg-layer-1', '#FFFFFF'), tuned('alias-bg-layer-1', '#25272C', 25)),
  'mw-outline-fade': role('linear-gradient(to bottom, transparent, var(--mw-canvas))'),
  'mw-card-root': role('#F2F6FF', '#22293A'),
  'mw-dot': role('#DBE0E8', '#2A2C32'),
  'mw-dot-pattern': role('radial-gradient(circle, var(--mw-dot) 1px, transparent 1px)'),
  'mw-track': role(
    tuned('alias-bg-module-platform', '#EEF0F4', 15),
    tuned('alias-bg-module-platform', '#27292F', 15),
  ),
  'mw-thumb': role(
    host('alias-bg-layer-1', '#FFFFFF'),
    tuned('alias-button-elevated-fill', '#353841', 15),
  ),
  'mw-popover': role(host('alias-bg-layer-2', '#FFFFFF'), tuned('alias-bg-layer-2', '#26282E', 25)),
  'mw-card-ring': role(
    host('alias-border-l1', 'rgba(15,23,42,.06)'),
    host('alias-border-l2', 'rgba(255,255,255,.08)'),
  ),
  'mw-border-input': role('#7C8798', '#8C96A6'),
  /* Outline borders */
  'mw-border-choice': role('#8992A0', '#717988'),
  'mw-hover': role(
    host('alias-interactive-bg-hover', 'rgba(38,49,72,.06)'),
    host('alias-interactive-bg-hover', 'rgba(255,255,255,.08)'),
  ),
  'mw-fg': role(host('alias-label-primary', '#111827'), host('alias-label-primary', '#F3F4F6')),
  'mw-fg-secondary': role(
    tuned('alias-label-secondary', '#525C6C', 30),
    tuned('alias-label-secondary', '#A3ACBA', 30),
  ),
  'mw-fg-muted': role('#5E6878', '#A3ACBA'),
  'mw-brand': role('#2655D1', '#73A4FF'),
  /* Map and outline numbering, soft card style. */
  'mw-number-chapter-fg': role('#1A3FA8', '#A6C8FF'),
  'mw-number-chapter-bg': role('#E0EAFF', '#223557'),
  'mw-number-chapter-border': role('#AFC7FA', '#416299'),
  'mw-number-chapter-fg-hover': role('#163694', '#B5D2FF'),
  'mw-number-chapter-bg-hover': role('#D5E3FF', '#294069'),
  'mw-number-chapter-border-hover': role('#98B7F8', '#5075B3'),
  'mw-number-chapter-fg-selected': role('#143187', '#BDD7FF'),
  'mw-number-chapter-bg-selected': role('#D1E0FF', '#2D4775'),
  'mw-number-chapter-border-selected': role('#8AAEF6', '#5D86CC'),
  'mw-number-chapter-bg-pending': role('#E4EDFF', '#24375A'),
  'mw-number-chapter-border-pending': role('#B2C9F8', '#45669C'),
  'mw-number-section-fg': role('#234EC4', '#8FB8FF'),
  'mw-number-section-bg': role('#EFF4FF', '#1E293D'),
  'mw-number-section-fg-hover': role('#1D44B0', '#9EC2FF'),
  'mw-number-section-bg-hover': role('#E5EEFF', '#25334C'),
  'mw-number-section-fg-selected': role('#1A3FA8', '#A8C8FF'),
  'mw-number-section-bg-selected': role('#DFE9FE', '#283A5A'),
  'mw-number-section-bg-pending': role('#F1F5FF', '#212D42'),
  'mw-number-item-fg': role('#38548C', '#8BA4CC'),
  'mw-number-item-fg-hover': role('#2C467A', '#9CB3D8'),
  'mw-number-item-fg-selected': role('#24417D', '#9BB4DB'),
  // Dark primary keeps white type legible. Channel offsets derive the button fill from the accent.
  'mw-brand-btn': role(
    alias('mw-brand'),
    'rgb(from var(--mw-brand) calc(r - 59) calc(g - 54) calc(b - 23))',
  ),
  'mw-brand-btn-fg': role(host('alias-label-on-color', '#FFFFFF')),
  'mw-sel-bg': role('#F2F6FF', '#1E2940'),
  'mw-sel-ring': role(alias('mw-brand')),
  'mw-marquee-fill': role('color-mix(in srgb, var(--mw-brand) 8%, transparent)'),
  'mw-edge': role('#717E91', '#717B8C'),
  'mw-edge-active': role(alias('mw-brand')),
  'mw-check-ink': role(alias('mw-brand-btn-fg'), alias('mw-canvas')),
  'mw-pencil-bg': role('color-mix(in srgb, var(--mw-brand) 16%, var(--mw-card))'),
  'mw-pending-current': role('#662E05', '#FFFAEE'),
  'mw-revision-insert': role('#FBEACB', '#45351F'),
  'mw-tooltip-bg': role(host('alias-tooltip-bg', '#2C2C2E'), host('alias-tooltip-bg', '#43454A')),
  'mw-tooltip-fg': role(host('alias-tooltip-label', '#FFFFFF')),
  'bg-surface': role(alias('mw-surface')),
  'bg-canvas': role(alias('mw-canvas')),
  'bg-sticky': role(alias('mw-track')),
  'bg-card': role(alias('mw-card')),
  'bg-para': role('#F9FAFC', alias('mw-card')),
  'bg-popover': role(alias('mw-popover')),
  'bg-paper': role('#FFFFFF', '#1C1D21'),
  'bg-hover': role(alias('mw-hover')),
  'bg-selected': role(alias('mw-sel-bg')),
  'border-subtle': role(host('alias-border-l2', '#E0E4EA'), host('alias-border-l2', '#383B42')),
  'border-card': role('#CFD8E3', '#38414E'),
  'border-paper': role('#D5DCE6', alias('border-card')),
  'border-strong': role('#B9C5D4', '#41546C'),
  'border-selected': role(alias('mw-sel-ring')),
  'border-control': role(alias('mw-border-input')),
  'bg-tree-selection': role(alias('mw-sel-bg')),
  'text-primary': role(alias('mw-fg')),
  'text-secondary': role(alias('mw-fg-secondary')),
  'text-disabled': role(alias('mw-fg-muted')),
  'brand-fg': role(alias('mw-brand')),
  'brand-btn-bg': role(alias('mw-brand-btn')),
  'brand-btn-fg': role(alias('mw-brand-btn-fg')),
  overlay: role(
    host('alias-bg-mask-1', 'rgba(15,23,42,.24)'),
    host('alias-bg-mask-1', 'rgba(0,0,0,.5)'),
  ),
  'status-pending-bar': role('#D67606', '#D97706'),
  'status-pending-text': role('#924505', '#F5B041'),
  'status-pending-bg': role('#FFF7E8', '#282115'),
  'status-conflict-bar': role('#C8332B', '#EF4444'),
  'status-conflict-text': role('#BC241A', '#F88379'),
  'status-conflict-bg': role('#FEF2F2', '#2A191B'),
  'status-adopted-bar': role('#2F855A', '#3B8764'),
  'status-adopted-text': role('#176B43', '#68C797'),
  'status-adopted-bg': role('#ECFDF3', '#16251F'),
  'rev-del-text': role(alias('text-secondary')),
  'rev-ins-text': role(alias('brand-fg')),
  'rev-key-text': role('#5C2D04', '#FDECC8'),
  'rev-key-bg': role('#FDECC8', '#5C3409'),
  'warn-text': role(alias('status-pending-text')),
  'warn-bg': role(alias('status-pending-bg')),
  'error-text': role(alias('status-conflict-text')),
  'error-border': role(alias('status-conflict-bar')),
  'danger-text': role(alias('status-conflict-text')),
  'success-text': role(alias('status-adopted-text')),
  'map-line': role(alias('border-strong')),
} as const;

const softStyle = {
  colors: softColors,
  shadow: {
    card: role('none'),
    paper: role('0 1px 3px rgba(24,34,48,.04)'),
    node: role(
      '0 1px 2px rgba(15,23,42,.06), 0 4px 12px rgba(15,23,42,.04), 0 0 0 1px var(--mw-card-ring)',
      '0 1px 2px rgba(0,0,0,.25), 0 4px 12px rgba(0,0,0,.18), 0 0 0 1px var(--mw-card-ring)',
    ),
    root: role(
      '0 2px 6px color-mix(in srgb, var(--mw-brand) 8%, transparent), 0 6px 18px rgba(15,23,42,.05), 0 0 0 1px color-mix(in srgb, var(--mw-brand) 16%, transparent)',
      '0 4px 16px rgba(0,0,0,.3), 0 0 0 1px var(--mw-card-ring)',
    ),
    selected: role(
      '0 0 0 5px color-mix(in srgb, var(--mw-sel-ring) 14%, transparent), 0 4px 12px color-mix(in srgb, var(--mw-brand) 8%, transparent)',
      '0 0 0 5px color-mix(in srgb, var(--mw-sel-ring) 22%, transparent)',
    ),
    pop: role(
      '0 12px 32px rgba(15,23,42,.12), 0 2px 6px rgba(15,23,42,.06), 0 0 0 1px var(--mw-card-ring)',
      'inset 0 1px 0 var(--mw-card-ring), 0 12px 32px rgba(0,0,0,.4), 0 2px 6px rgba(0,0,0,.24), 0 0 0 1px var(--mw-card-ring)',
    ),
    floating: role(
      '0 4px 16px rgba(15,23,42,.08), 0 0 0 1px var(--mw-card-ring)',
      'inset 0 1px 0 var(--mw-card-ring), 0 4px 16px rgba(0,0,0,.32), 0 0 0 1px var(--mw-card-ring)',
    ),
    thumb: role('0 1px 3px rgba(15,23,42,.12)', '0 1px 3px rgba(0,0,0,.28)'),
    drawer: role('none'),
  },
  type,
  radius: {
    notice: 14,
    trayTop: 14,
    trayBottom: 11,
    flow: 20,
    main: 6,
    small: 6,
    button: 8,
    number: 5,
    card: 10,
    panel: 12,
    pill: 999,
  },
  controlSize: {
    writingMenu: 368,
    menuRow: 30,
    cornerReserve: 176,
    promptMax: 120,
    outlineColumn: 960,
    dotPitch: 20,
    /* Fullscreen AI dock */
    dockPanel: 780,
  },
  manuscript: {
    widths: [216, 226, 316],
    columnGap: 52,
    corner: 6,
    portRadius: 2,
    checkSize: 18,
    ordinalSize: 11,
    chapterSize: 14,
  },
  controlInset: { floatInset: 14, trackInset: 2 },
} as const;

/* Typeset style. */
const typesetColors = {
  ...scopeColors,
  'mw-surface': role('#FAF9F6', '#161617'),
  'mw-canvas': role('#FAF9F6', '#161617'),
  'mw-desk': role('#F2F0EA', '#121213'),
  'mw-card': role(host('alias-bg-layer-1', '#FFFFFF'), tuned('alias-bg-layer-1', '#1E1E21', 25)),
  'mw-outline-fade': role('linear-gradient(to bottom, transparent, var(--mw-canvas))'),
  'mw-card-root': role('#FAF9F6', '#161617'),
  'mw-capsule': role('#EFECE6', '#262629'),
  'mw-capsule-hover': role('#E6E2DA', '#2F2F33'),
  'mw-dot': role('#FAF9F6', '#161617'),
  'mw-dot-pattern': role('none'),
  'mw-track': role('#EFECE6', '#262629'),
  'mw-thumb': role(
    host('alias-bg-layer-1', '#FFFFFF'),
    tuned('alias-button-elevated-fill', '#323236', 15),
  ),
  'mw-popover': role(host('alias-bg-layer-2', '#FFFFFF'), tuned('alias-bg-layer-2', '#232326', 25)),
  'mw-card-ring': role(
    host('alias-border-l2', 'rgba(28,27,25,.09)'),
    host('alias-border-l2', 'rgba(255,255,255,.09)'),
  ),
  'mw-border-input': role('#7D7A72', '#8D8B85'),
  'mw-border-choice': role('#939088', '#74726D'),
  'mw-hover': role(
    host('alias-interactive-bg-hover', 'rgba(28,27,25,.05)'),
    host('alias-interactive-bg-hover', 'rgba(255,255,255,.07)'),
  ),
  'mw-fg': role(host('alias-label-primary', '#1C1B19'), host('alias-label-primary', '#F0EFEA')),
  'mw-fg-secondary': role(
    tuned('alias-label-secondary', '#57554F', 30),
    tuned('alias-label-secondary', '#ABA8A1', 30),
  ),
  'mw-fg-muted': role('#625F58', '#A3A098'),
  'mw-brand': role('#254C82', '#7CA8EB'),
  /* Map and outline numbering, typeset style. */
  'mw-number-chapter-fg': role('#1A3A69', '#A5C7F7'),
  'mw-number-chapter-bg': role('#DCE6F3', '#21324B'),
  'mw-number-chapter-border': role('#B1C5DF', '#3E5980'),
  'mw-number-chapter-fg-hover': role('#163159', '#B4D1FA'),
  'mw-number-chapter-bg-hover': role('#D0DDF0', '#283D5B'),
  'mw-number-chapter-border-hover': role('#9DB5D6', '#4C6B99'),
  'mw-number-chapter-fg-selected': role('#142D52', '#BDD7FC'),
  'mw-number-chapter-bg-selected': role('#CDDCEF', '#2C4366'),
  'mw-number-chapter-border-selected': role('#8FAAD0', '#5A7EB0'),
  'mw-number-chapter-bg-pending': role('#E2EAF5', '#23344E'),
  'mw-number-chapter-border-pending': role('#B5C8E0', '#425E85'),
  'mw-number-section-fg': role('#24497D', '#8EB5EE'),
  'mw-number-section-bg': role('#ECF1F8', '#1B2638'),
  'mw-number-section-fg-hover': role('#1E3E6C', '#9DC0F3'),
  'mw-number-section-bg-hover': role('#E2EAF4', '#223147'),
  'mw-number-section-fg-selected': role('#1B3A66', '#A7C7F6'),
  'mw-number-section-bg-selected': role('#DDE7F4', '#263854'),
  'mw-number-section-bg-pending': role('#EFF3F9', '#1E2A3D'),
  'mw-number-item-fg': role('#3B5578', '#8FA6C7'),
  'mw-number-item-fg-hover': role('#2F4869', '#9FB4D3'),
  'mw-number-item-fg-selected': role('#284366', '#9DB4D4'),
  'mw-brand-btn': role(
    host('alias-button-primary-fill', '#1C1B19'),
    host('alias-button-primary-fill', '#ECEBE6'),
  ),
  'mw-brand-btn-fg': role(
    host('alias-label-primary-foreground', '#FFFFFF'),
    host('alias-label-primary-foreground', '#161617'),
  ),
  'mw-sel-bg': role('#EBF1FA', '#1C293E'),
  'mw-sel-ring': role(alias('mw-brand')),
  'mw-marquee-fill': role('color-mix(in srgb, var(--mw-brand) 8%, transparent)'),
  'mw-edge': role('#8B877E', '#73716B'),
  'mw-edge-active': role(alias('mw-brand')),
  'mw-check-ink': role(host('alias-label-on-color', '#FFFFFF'), alias('mw-canvas')),
  'mw-pencil-bg': role('color-mix(in srgb, var(--mw-brand) 14%, var(--mw-sel-bg))'),
  'mw-pending-current': role('#522202', '#FFFAEE'),
  'mw-revision-insert': role('#FBEACB', '#45351F'),
  'mw-tooltip-bg': role(host('alias-tooltip-bg', '#2C2C2E'), host('alias-tooltip-bg', '#43454A')),
  'mw-tooltip-fg': role(host('alias-tooltip-label', '#FFFFFF')),
  'bg-surface': role(alias('mw-surface')),
  'bg-canvas': role(alias('mw-canvas')),
  'bg-sticky': role(alias('mw-track')),
  'bg-card': role(alias('mw-card')),
  'bg-para': role('#FAF9F6', '#1A1A1D'),
  'bg-popover': role(alias('mw-popover')),
  'bg-paper': role('#FFFFFF', '#1C1C1E'),
  'bg-hover': role(alias('mw-hover')),
  'bg-selected': role(alias('mw-sel-bg')),
  'border-subtle': role(alias('mw-card-ring')),
  'border-card': role('#D8D4CC', '#35353A'),
  'border-paper': role('#E2DFD7', '#2E2E33'),
  'border-strong': role('#B5B1A8', '#4E4E55'),
  'border-selected': role(alias('mw-sel-ring')),
  'border-control': role(alias('mw-border-input')),
  'bg-tree-selection': role(alias('mw-sel-bg')),
  'text-primary': role(alias('mw-fg')),
  'text-secondary': role(alias('mw-fg-secondary')),
  'text-disabled': role(alias('mw-fg-muted')),
  'brand-fg': role(alias('mw-brand')),
  'brand-btn-bg': role(alias('mw-brand-btn')),
  'brand-btn-fg': role(alias('mw-brand-btn-fg')),
  overlay: role(
    host('alias-bg-mask-1', 'rgba(28,27,25,.24)'),
    host('alias-bg-mask-1', 'rgba(0,0,0,.5)'),
  ),
  'status-pending-bar': role('#C86A08', '#D97706'),
  'status-pending-text': role('#8E4404', '#F5B041'),
  'status-pending-bg': role('#FBF4E6', '#251F15'),
  'status-conflict-bar': role('#C8332B', '#EF4444'),
  'status-conflict-text': role('#B42318', '#F88379'),
  'status-conflict-bg': role('#FDF2F1', '#28191A'),
  'status-adopted-bar': role('#2F855A', '#3B8764'),
  'status-adopted-text': role('#1B6642', '#68C797'),
  'status-adopted-bg': role('#EFF8F3', '#16241E'),
  'rev-del-text': role(alias('text-secondary')),
  'rev-ins-text': role(alias('brand-fg')),
  'rev-key-text': role('#5C2D04', '#FDECC8'),
  'rev-key-bg': role('#FDECC8', '#5C3409'),
  'warn-text': role(alias('status-pending-text')),
  'warn-bg': role(alias('status-pending-bg')),
  'error-text': role(alias('status-conflict-text')),
  'error-border': role(alias('status-conflict-bar')),
  'danger-text': role(alias('status-conflict-text')),
  'success-text': role(alias('status-adopted-text')),
  'map-line': role(alias('mw-edge')),
} as const;

const typesetStyle = {
  colors: typesetColors,
  shadow: {
    card: role('none'),
    paper: role(
      '0 2px 12px rgba(28,27,25,.05), 0 0 0 1px var(--mw-card-ring)',
      '0 2px 12px rgba(0,0,0,.32), 0 0 0 1px var(--mw-card-ring)',
    ),
    node: role('none'),
    root: role('none'),
    selected: role('none'),
    pop: role(
      '0 10px 30px rgba(28,27,25,.10), 0 1px 3px rgba(28,27,25,.06), 0 0 0 1px var(--mw-card-ring)',
      'inset 0 1px 0 var(--mw-card-ring), 0 10px 30px rgba(0,0,0,.42), 0 1px 3px rgba(0,0,0,.24), 0 0 0 1px var(--mw-card-ring)',
    ),
    floating: role(
      '0 4px 16px rgba(28,27,25,.07), 0 0 0 1px var(--mw-card-ring)',
      'inset 0 1px 0 var(--mw-card-ring), 0 4px 16px rgba(0,0,0,.34), 0 0 0 1px var(--mw-card-ring)',
    ),
    thumb: role('0 1px 2px rgba(28,27,25,.08)', '0 1px 2px rgba(0,0,0,.28)'),
    drawer: role('none'),
  },
  type: {
    aux: { size: 12, line: 18 },
    body: { size: 13, line: 21 },
    chapter: { size: 15, line: 23 },
    doc: { size: 17, line: 26, narrow: 14 },
    root: { size: 20, line: 28 },
  },
  radius: {
    notice: 12,
    trayTop: 14,
    trayBottom: 11,
    flow: 20,
    main: 6,
    small: 6,
    button: 6,
    number: 4,
    card: 14,
    panel: 10,
    pill: 999,
  },
  controlSize: {
    writingMenu: 368,
    menuRow: 30,
    cornerReserve: 176,
    promptMax: 120,
    outlineColumn: 720,
    dotPitch: 20,
    /* Fullscreen AI dock */
    dockPanel: 720,
  },
  manuscript: {
    widths: [216, 226, 316],
    columnGap: 52,
    corner: 6,
    portRadius: 1,
    checkSize: 18,
    ordinalSize: 11,
    chapterSize: 15,
    stroke: 1,
  },
  controlInset: { floatInset: 14, trackInset: 2 },
} as const;

const editorStyles = {
  soft: softStyle,
  /* Typeset style. */
  typeset: typesetStyle,
};

export type EditorStyle = keyof typeof editorStyles;
export const editorStyleNames = Object.keys(editorStyles) as EditorStyle[];

export const styleTokens = {
  ...softStyle,
  space,
  weight: { regular: 400, medium: 500, semibold: 600, bold: 700 },
  progressGradient: 'linear-gradient(90deg, transparent, var(--brand-fg), transparent)',
  leading: { review: 1.88, reflow: 1.9 },
  font: {
    ui: "'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', 'Noto Sans CJK SC', sans-serif",
    heiti: "SimHei, 'Heiti SC', var(--mw-font-ui)",
    standard: "SimSun, '宋体', 'Songti SC', 'Noto Serif CJK SC', serif",
    official: "FangSong, 'FangSong_GB2312', 'STFangsong', 'Noto Serif CJK SC', serif",
    title:
      "'FZXiaoBiaoSong-B05S', '方正小标宋简体', SimSun, 'Songti SC', 'Noto Serif CJK SC', serif",
    kai: "KaiTi, STKaiti, 'Noto Serif CJK SC', serif",
  },
  // Hairline and optical offsets are independent of the spacing grid.
  detail: {
    hairline: 1,
    scopeDash: 1.5,
    focus: 2,
    bar: 3,
    hoverOffset: 5,
    numberMapPad: 7,
    numberSectionPad: 6,
    numberOutlineLine: type.body.line,
    summaryGap: 10,
    panelInset: 10,
  },
  icon: { size: 16, stroke: 1.5, dot: 1.25, ellipsisDot: 1.65 },
  motion: {
    noticeUndo: 5000,
    noticeStatus: 4000,
    noticeExit: 160,
    move: 180,
    fade: 150,
    spin: 1000,
    panel: 200,
    stagger: 50,
    group: 400,
    retreatStagger: 20,
    badge: 220,
    sweep: 1600,
    breathe: 1400,
    flowEase: 'cubic-bezier(0.22, 1, 0.36, 1)',
    sweepEase: 'cubic-bezier(0.4, 0, 0.2, 1)',
    easing: 'ease-out',
  },
  opacity: { mutedAction: 0.62, shimmer: 0.4, nodeSweep: 0.45, liveDot: 0.35 },
  size: {
    iconSmall: 12,
    fold: 20,
    controlSmall: 24,
    button: 28,
    capsule: 32,
    heading: 36,
    row: 40,
    rowWide: 44,
    toolbar: 48,
    menuClearance: 60,
    fieldMin: 64,
    fieldNote: 72,
    editorMin: 76,
    paneMin: 80,
    topbar: 82,
    topbarWide: 88,
    field: 96,
    list: 100,
    directoryCell: 104,
    chapterCell: 120,
    fieldBody: 132,
    diffCompact: 140,
    submenu: 148,
    conflictText: 160,
    diff: 180,
    errorDetails: 200,
    noticeError: 540,
    drawerMin: 220,
    menu: 224,
    menuMax: 240,
    drawer: 260,
    moreMenu: 284,
    settings: 300,
    editorCard: 320,
    actionDrawer: 340,
    reviewDrawer: 360,
    message: 400,
    profile: 412,
    documentDrawer: 420,
    readingColumn: 480,
    editorFallback: 620,
    /* Fullscreen AI dock */
    footerSlot: 56,
    dockMinHeight: 560,
  },
  zoom: {
    actual: 1,
    mapMin: 0.05,
    mapMax: 3,
    pageMin: 0.2,
    step: 1.15,
    percent: 100,
    wheelLine: 16,
    wheelLimit: 600,
    wheelSensitivity: 0.0018,
  },
  resize: { min: 120, initial: 180, max: 420 },
  outline: { indentStart: 2, maxIndent: 6 },
  relative: {
    targetList: '6em',
    editorLines: '12em',
    docPicker: '32rem',
    quoteOpen: '-0.22em',
    quoteClose: '-0.26em',
  },
  breakpoint: { phone: 390, compact: 450, narrow: 600, panel: 680, wide: 800 },
  map: {
    minExtent: 1,
    glyphAdvanceEm: { separator: 0.28, narrow: 0.4, digit: 0.56, latin: 0.7, full: 1 },
    stroke: 1.5,
    margin: space.large,
    fitInset: 2 * space.large,
    initialWidth: 359,
    denseAbove: 80,
    spineViewports: 3,
    hideLabelsBelow: 0.2,
    card: {
      border: 1,
      padX: space.medium,
      padY: space.medium,
      tightX: space.small,
      tightY: space.small,
      denseY: 1,
      gap: space.small,
      fold: 20,
      smallFold: 16,
      minHeight: 54,
      denseMinHeight: 23,
      minLines: 1,
      maxLines: 2,
      narrowRootLines: 3,
      prefixShare: 0.5,
    },
    right: {
      widths: softStyle.manuscript.widths,
      narrowWidths: [146, 136, 180],
      narrowMinHeights: [62, 66, 46],
      columnGap: softStyle.manuscript.columnGap,
      narrowGap: space.page,
      chapterGap: space.page,
      rowGap: space.large,
      denseGap: 2,
      anchorOffset: space.regular,
    },
    down: {
      rootMin: 218,
      rootMax: 480,
      chapter: 232,
      compactChapter: 200,
      indent: space.page,
      columnGap: space.large,
      rootGap: 64,
      chapterGap: space.section,
      rowGap: space.section,
    },
    directory: {
      indent: space.gutter,
      wideWidth: 480,
      minWidth: 160,
      maxWidth: 280,
      gap: space.regular,
    },
    edge: {
      directoryInset: 8,
      downInset: space.regular,
      stem: space.page,
      radius: softStyle.manuscript.corner,
    },
  },
} as const;

export const { map: mapTokens, breakpoint: breakpoints } = styleTokens;

/** Emit scoped variables and materialize container conditions, which cannot resolve var(). */
export function compileStyle(source: string): string {
  const t = styleTokens;
  const px = (prefix: string, values: Readonly<Record<string, number>>) =>
    Object.entries(values).map(([name, value]) => `  --${prefix}-${name}: ${value}px;`);
  const values = (prefix: string, items: Readonly<Record<string, string | number>>) =>
    Object.entries(items).map(([key, value]) => `  --${prefix}-${key}: ${value};`);
  const shared = [
    ...values('mw-segments', { views: 3, review: 2 }),
    ...px('mw-space', t.space),
    ...px('mw-breakpoint', t.breakpoint),
    `  --mw-progress-gradient: ${t.progressGradient};`,
    ...px('mw-detail', t.detail),
    ...px('mw-size', t.size),
    ...values('mw-weight', t.weight),
    ...values('mw-opacity', t.opacity),
    ...Object.entries(t.motion).map(
      ([name, value]) =>
        `  --mw-motion-${name}: ${typeof value === 'number' ? value + 'ms' : value};`,
    ),
    ...values('mw-leading', t.leading),
    ...values('mw-relative', t.relative),
    ...values('mw-font', t.font),
    `  --mw-icon-size: ${t.icon.size}px;`,
    `  --mw-map-stroke: ${t.map.stroke};`,
    `  --mw-paper-width: ${printLayout.widthMm}mm;`,
    `  --mw-paper-height: ${printLayout.heightMm}mm;`,
    `  --mw-paper-line: ${printLayout.official.linePt}pt;`,
    `  --mw-paper-title: ${printLayout.official.titlePt}pt;`,
    `  --mw-paper-footer: ${printLayout.official.footerPt}pt;`,
    ...Object.entries(printLayout.standard).map(
      ([key, value]) => `  --mw-print-${key}: ${value}${key.endsWith('Pt') ? 'pt' : ''};`,
    ),
    ...px('mw-map', {
      border: t.map.card.border,
      'pad-x': t.map.card.padX,
      'pad-y': t.map.card.padY,
      'tight-x': t.map.card.tightX,
      'tight-y': t.map.card.tightY,
      'dense-y': t.map.card.denseY,
      gap: t.map.card.gap,
      fold: t.map.card.fold,
      'small-fold': t.map.card.smallFold,
    }),
    `  --mw-map-prefix-max: ${100 * t.map.card.prefixShare}%;`,
  ];
  function theme(style: keyof typeof editorStyles, name: 'light' | 'dark') {
    const visual = editorStyles[style];
    const declarations = [
      ...Object.entries(visual.colors).map(([key, color]) => `  --${key}: ${color[name]};`),
      ...Object.entries(visual.shadow).map(
        ([key, shadow]) => `  --shadow-${key}: ${shadow[name]};`,
      ),
    ];
    if (name === 'light') {
      declarations.push(
        ...Object.entries(visual.type).flatMap(([key, font]) => px(`mw-${key}`, font)),
        ...px('mw-radius', visual.radius),
        ...px('mw-size', visual.controlSize),
        ...px('mw-detail', visual.controlInset),
        ...px('mw-ordinal', { size: visual.manuscript.ordinalSize }),
        ...px('mw-map-chapter', { size: visual.manuscript.chapterSize }),
        ...px('mw-map-check', { size: visual.manuscript.checkSize }),
        ...px('mw-map-port', { radius: visual.manuscript.portRadius }),
        ...('stroke' in visual.manuscript
          ? [`  --mw-map-stroke: ${visual.manuscript.stroke};`]
          : []),
      );
    }
    return `${name === 'dark' ? 'body[data-ds-dark-theme] ' : ''}.mw-app[data-mw-style="${style}"] {\n${declarations.join('\n')}\n}\n`;
  }
  const rules = source.replace(
    /(@container\s*\([\w-]+:\s*)var\(--mw-breakpoint-(\w+)\)/g,
    (_, start, key: string) => {
      if (!Object.hasOwn(breakpoints, key)) throw Error(`Unknown container breakpoint: ${key}`);
      return start + breakpoints[key as keyof typeof breakpoints] + 'px';
    },
  );
  const chat = (dark: boolean) =>
    `${dark ? 'body[data-ds-dark-theme] ' : ''}.mw-chat-integrity { --error-border: ${t.colors['status-conflict-bar'][dark ? 'dark' : 'light']}; --mw-detail-hairline: ${t.detail.hairline}px; --mw-radius-main: ${t.radius.main}px; --mw-space-regular: ${space.regular}px; --mw-space-medium: ${space.medium}px; --mw-body-line: ${type.body.line}px; }\n`;
  const reviewQuote = (name: 'light' | 'dark') =>
    `${name === 'dark' ? 'body[data-ds-dark-theme] ' : ''}[data-mw-review-quote] { ${(['status-pending-text', 'status-pending-bg', 'status-pending-bar'] as const).map((key) => `--${key}: ${t.colors[key][name]};`).join(' ')} --mw-detail-hairline: ${t.detail.hairline}px; }\n`;
  return (
    `.mw-app {\n${shared.join('\n')}\n}\n` +
    (Object.keys(editorStyles) as (keyof typeof editorStyles)[])
      .map((style) => theme(style, 'light') + theme(style, 'dark'))
      .join('') +
    `.mw-import-dialog, .mw-input-dock {\n${shared.join('\n')}\n  --mw-tray-shadow: var(--dsw-elevation-panel, var(--shadow-floating));\n}\n` +
    (Object.keys(editorStyles) as (keyof typeof editorStyles)[])
      .map((style) =>
        (theme(style, 'light') + theme(style, 'dark')).replaceAll(
          '.mw-app[',
          ':is(.mw-import-dialog, .mw-input-dock)[',
        ),
      )
      .join('') +
    chat(false) +
    chat(true) +
    reviewQuote('light') +
    reviewQuote('dark') +
    rules
  );
}
