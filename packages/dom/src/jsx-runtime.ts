import type { Bindable } from "@loom-ui/core";
import type { LoomNode, RawHtmlValue } from "./types.js";

export { Fragment } from "./nodes.js";

type StandardCSSPropertyKeys = {
  [K in keyof CSSStyleDeclaration]: K extends string
    ? CSSStyleDeclaration[K] extends string
      ? K extends "cssText"
        ? never
        : K
      : never
    : never;
}[keyof CSSStyleDeclaration];

export type CSSProperties = {
  [K in StandardCSSPropertyKeys]?: string | number | null | undefined;
} & {
  [key: `--${string}`]: string | number | null | undefined;
} & {
  [key: `${string}-${string}`]: string | number | null | undefined;
};

export type DomEventHandler<T extends EventTarget, E extends Event> = (
  event: E & { readonly currentTarget: T }
) => void;

export interface DomEventHandlers<T extends EventTarget> {
  onClick?: DomEventHandler<T, MouseEvent>;
  onDblClick?: DomEventHandler<T, MouseEvent>;
  onContextMenu?: DomEventHandler<T, MouseEvent>;
  onMouseDown?: DomEventHandler<T, MouseEvent>;
  onMouseUp?: DomEventHandler<T, MouseEvent>;
  onMouseEnter?: DomEventHandler<T, MouseEvent>;
  onMouseLeave?: DomEventHandler<T, MouseEvent>;
  onMouseMove?: DomEventHandler<T, MouseEvent>;
  onMouseOver?: DomEventHandler<T, MouseEvent>;
  onMouseOut?: DomEventHandler<T, MouseEvent>;
  onPointerDown?: DomEventHandler<T, PointerEvent>;
  onPointerUp?: DomEventHandler<T, PointerEvent>;
  onPointerMove?: DomEventHandler<T, PointerEvent>;
  onPointerEnter?: DomEventHandler<T, PointerEvent>;
  onPointerLeave?: DomEventHandler<T, PointerEvent>;
  onPointerCancel?: DomEventHandler<T, PointerEvent>;
  onPointerOver?: DomEventHandler<T, PointerEvent>;
  onPointerOut?: DomEventHandler<T, PointerEvent>;
  onGotPointerCapture?: DomEventHandler<T, PointerEvent>;
  onLostPointerCapture?: DomEventHandler<T, PointerEvent>;
  onTouchStart?: DomEventHandler<T, TouchEvent>;
  onTouchMove?: DomEventHandler<T, TouchEvent>;
  onTouchEnd?: DomEventHandler<T, TouchEvent>;
  onTouchCancel?: DomEventHandler<T, TouchEvent>;
  onKeyDown?: DomEventHandler<T, KeyboardEvent>;
  onKeyUp?: DomEventHandler<T, KeyboardEvent>;
  onKeyPress?: DomEventHandler<T, KeyboardEvent>;
  onFocus?: DomEventHandler<T, FocusEvent>;
  onBlur?: DomEventHandler<T, FocusEvent>;
  onFocusIn?: DomEventHandler<T, FocusEvent>;
  onFocusOut?: DomEventHandler<T, FocusEvent>;
  onInput?: DomEventHandler<T, Event>;
  onBeforeInput?: DomEventHandler<T, InputEvent>;
  onChange?: DomEventHandler<T, Event>;
  onInvalid?: DomEventHandler<T, Event>;
  onSubmit?: DomEventHandler<T, SubmitEvent>;
  onReset?: DomEventHandler<T, Event>;
  onSelect?: DomEventHandler<T, Event>;
  onCompositionStart?: DomEventHandler<T, CompositionEvent>;
  onCompositionUpdate?: DomEventHandler<T, CompositionEvent>;
  onCompositionEnd?: DomEventHandler<T, CompositionEvent>;
  onScroll?: DomEventHandler<T, Event>;
  onWheel?: DomEventHandler<T, WheelEvent>;
  onDrag?: DomEventHandler<T, DragEvent>;
  onDragStart?: DomEventHandler<T, DragEvent>;
  onDragEnd?: DomEventHandler<T, DragEvent>;
  onDragEnter?: DomEventHandler<T, DragEvent>;
  onDragLeave?: DomEventHandler<T, DragEvent>;
  onDragOver?: DomEventHandler<T, DragEvent>;
  onDrop?: DomEventHandler<T, DragEvent>;
  onCopy?: DomEventHandler<T, ClipboardEvent>;
  onCut?: DomEventHandler<T, ClipboardEvent>;
  onPaste?: DomEventHandler<T, ClipboardEvent>;
  onLoad?: DomEventHandler<T, Event>;
  onError?: DomEventHandler<T, Event>;
  onToggle?: DomEventHandler<T, Event>;
  onAnimationStart?: DomEventHandler<T, AnimationEvent>;
  onAnimationEnd?: DomEventHandler<T, AnimationEvent>;
  onAnimationIteration?: DomEventHandler<T, AnimationEvent>;
  onTransitionEnd?: DomEventHandler<T, TransitionEvent>;
}

export interface LoomElementAttributes<T extends Element> extends DomEventHandlers<T> {
  children?: LoomNode;
  id?: string;
  class?: string | null | undefined;
  classList?: Record<string, boolean | null | undefined>;
  style?: string | CSSProperties | null | undefined;
  ref?: (el: T) => void;
  title?: string;
  tabIndex?: number;
  role?: string;
  slot?: string;
  part?: string;
  lang?: string;
  dir?: "ltr" | "rtl" | "auto";
  hidden?: boolean | "until-found";
  draggable?: boolean;
  inert?: boolean;
  spellCheck?: boolean;
  translate?: "yes" | "no";
  contentEditable?: boolean | "true" | "false" | "inherit" | "plaintext-only";
  inputMode?: "none" | "text" | "tel" | "url" | "email" | "numeric" | "decimal" | "search";
  enterKeyHint?: "enter" | "done" | "go" | "next" | "previous" | "search" | "send";
  popover?: "" | "auto" | "manual";

  // Explicit Raw HTML opt-in; standard unsafe HTML sinks are forbidden at compile time.
  rawHtml?: RawHtmlValue | null | undefined;
  innerHTML?: never;
  outerHTML?: never;
  dangerouslySetInnerHTML?: never;

  // Dynamic attribute namespaces (ARIA, data-*, explicit prop:/attr:/on: overrides).
  [key: `aria-${string}`]: string | number | boolean | null | undefined;
  [key: `data-${string}`]: string | number | boolean | null | undefined;
  [key: `prop:${string}`]: unknown;
  [key: `attr:${string}`]: string | number | boolean | null | undefined;
  [key: `on:${string}`]: (event: Event) => void;
}

export type HTMLAttributes<T extends HTMLElement = HTMLElement> = LoomElementAttributes<T>;

export interface AnchorHTMLAttributes extends HTMLAttributes<HTMLAnchorElement> {
  href?: string;
  target?: string;
  rel?: string;
  download?: string | boolean;
  hrefLang?: string;
  type?: string;
  referrerPolicy?: ReferrerPolicy;
  ping?: string;
}

export interface AreaHTMLAttributes extends HTMLAttributes<HTMLAreaElement> {
  alt?: string;
  coords?: string;
  download?: string | boolean;
  href?: string;
  rel?: string;
  shape?: string;
  target?: string;
  referrerPolicy?: ReferrerPolicy;
}

export interface AudioHTMLAttributes extends HTMLAttributes<HTMLAudioElement> {
  src?: string;
  controls?: boolean;
  autoPlay?: boolean;
  loop?: boolean;
  muted?: boolean;
  preload?: "none" | "metadata" | "auto" | "";
  crossOrigin?: "anonymous" | "use-credentials" | "";
}

export interface BaseHTMLAttributes extends HTMLAttributes<HTMLBaseElement> {
  href?: string;
  target?: string;
}

export interface BlockquoteHTMLAttributes extends HTMLAttributes<HTMLQuoteElement> {
  cite?: string;
}

export interface ButtonHTMLAttributes extends HTMLAttributes<HTMLButtonElement> {
  type?: "button" | "submit" | "reset";
  disabled?: boolean;
  name?: string;
  value?: string | number;
  form?: string;
  formAction?: string;
  formMethod?: string;
  formNoValidate?: boolean;
  formTarget?: string;
  autoFocus?: boolean;
}

export interface CanvasHTMLAttributes extends HTMLAttributes<HTMLCanvasElement> {
  width?: number | string;
  height?: number | string;
}

export interface ColHTMLAttributes extends HTMLAttributes<HTMLTableColElement> {
  span?: number;
  width?: number | string;
}

export interface DataHTMLAttributes extends HTMLAttributes<HTMLDataElement> {
  value?: string | number;
}

export interface DetailsHTMLAttributes extends HTMLAttributes<HTMLDetailsElement> {
  open?: boolean;
  name?: string;
}

export interface DialogHTMLAttributes extends HTMLAttributes<HTMLDialogElement> {
  open?: boolean;
}

export interface EmbedHTMLAttributes extends HTMLAttributes<HTMLEmbedElement> {
  src?: string;
  type?: string;
  width?: number | string;
  height?: number | string;
}

export interface FieldsetHTMLAttributes extends HTMLAttributes<HTMLFieldSetElement> {
  disabled?: boolean;
  form?: string;
  name?: string;
}

export interface FormHTMLAttributes extends HTMLAttributes<HTMLFormElement> {
  action?: string;
  method?: string;
  encType?: string;
  name?: string;
  noValidate?: boolean;
  target?: string;
  autoComplete?: string;
  acceptCharset?: string;
}

export interface IframeHTMLAttributes extends HTMLAttributes<HTMLIFrameElement> {
  src?: string;
  srcDoc?: string;
  name?: string;
  width?: number | string;
  height?: number | string;
  sandbox?: string;
  allow?: string;
  allowFullScreen?: boolean;
  loading?: "eager" | "lazy";
  referrerPolicy?: ReferrerPolicy;
}

export interface ImgHTMLAttributes extends HTMLAttributes<HTMLImageElement> {
  src?: string;
  alt?: string;
  width?: number | string;
  height?: number | string;
  loading?: "eager" | "lazy";
  decoding?: "sync" | "async" | "auto";
  srcSet?: string;
  sizes?: string;
  crossOrigin?: "anonymous" | "use-credentials" | "";
  referrerPolicy?: ReferrerPolicy;
  useMap?: string;
  isMap?: boolean;
}

export interface InputHTMLAttributes extends HTMLAttributes<HTMLInputElement> {
  type?: string;
  value?: string | number;
  defaultValue?: string | number;
  checked?: boolean;
  defaultChecked?: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  placeholder?: string;
  name?: string;
  min?: string | number;
  max?: string | number;
  step?: string | number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  multiple?: boolean;
  accept?: string;
  autoComplete?: string;
  autoFocus?: boolean;
  list?: string;
  size?: number;
  form?: string;
  alt?: string;
  src?: string;
  width?: number | string;
  height?: number | string;
  capture?: boolean | "user" | "environment";
  bindValue?: Bindable<string>;
  bindChecked?: Bindable<boolean>;
}

export interface LabelHTMLAttributes extends HTMLAttributes<HTMLLabelElement> {
  for?: string;
  htmlFor?: string;
  form?: string;
}

export interface LiHTMLAttributes extends HTMLAttributes<HTMLLIElement> {
  value?: number;
}

export interface LinkHTMLAttributes extends HTMLAttributes<HTMLLinkElement> {
  href?: string;
  rel?: string;
  type?: string;
  media?: string;
  as?: string;
  crossOrigin?: "anonymous" | "use-credentials" | "";
  integrity?: string;
  referrerPolicy?: ReferrerPolicy;
  sizes?: string;
}

export interface MapHTMLAttributes extends HTMLAttributes<HTMLMapElement> {
  name?: string;
}

export interface MetaHTMLAttributes extends HTMLAttributes<HTMLMetaElement> {
  name?: string;
  content?: string;
  charSet?: string;
  httpEquiv?: string;
}

export interface MeterHTMLAttributes extends HTMLAttributes<HTMLMeterElement> {
  value?: number;
  min?: number;
  max?: number;
  low?: number;
  high?: number;
  optimum?: number;
  form?: string;
}

export interface ModHTMLAttributes extends HTMLAttributes<HTMLModElement> {
  cite?: string;
  dateTime?: string;
}

export interface ObjectHTMLAttributes extends HTMLAttributes<HTMLObjectElement> {
  data?: string;
  type?: string;
  name?: string;
  width?: number | string;
  height?: number | string;
  form?: string;
  useMap?: string;
}

export interface OlHTMLAttributes extends HTMLAttributes<HTMLOListElement> {
  reversed?: boolean;
  start?: number;
  type?: "1" | "a" | "A" | "i" | "I";
}

export interface OptgroupHTMLAttributes extends HTMLAttributes<HTMLOptGroupElement> {
  label?: string;
  disabled?: boolean;
}

export interface OptionHTMLAttributes extends HTMLAttributes<HTMLOptionElement> {
  value?: string | number;
  label?: string;
  disabled?: boolean;
  selected?: boolean;
}

export interface OutputHTMLAttributes extends HTMLAttributes<HTMLOutputElement> {
  for?: string;
  htmlFor?: string;
  form?: string;
  name?: string;
}

export interface ProgressHTMLAttributes extends HTMLAttributes<HTMLProgressElement> {
  value?: number;
  max?: number;
}

export interface ScriptHTMLAttributes extends HTMLAttributes<HTMLScriptElement> {
  src?: string;
  type?: string;
  async?: boolean;
  defer?: boolean;
  crossOrigin?: "anonymous" | "use-credentials" | "";
  integrity?: string;
  noModule?: boolean;
  referrerPolicy?: ReferrerPolicy;
}

export interface SelectHTMLAttributes extends HTMLAttributes<HTMLSelectElement> {
  value?: string;
  defaultValue?: string;
  selectedIndex?: number;
  disabled?: boolean;
  required?: boolean;
  name?: string;
  multiple?: boolean;
  size?: number;
  autoComplete?: string;
  autoFocus?: boolean;
  form?: string;
  bindValue?: Bindable<string>;
}

export interface SlotHTMLAttributes extends HTMLAttributes<HTMLSlotElement> {
  name?: string;
}

export interface SourceHTMLAttributes extends HTMLAttributes<HTMLSourceElement> {
  src?: string;
  type?: string;
  media?: string;
  sizes?: string;
  srcSet?: string;
  width?: number | string;
  height?: number | string;
}

export interface StyleHTMLAttributes extends HTMLAttributes<HTMLStyleElement> {
  media?: string;
  nonce?: string;
}

export interface TableCellHTMLAttributes extends HTMLAttributes<HTMLTableCellElement> {
  colSpan?: number;
  rowSpan?: number;
  headers?: string;
  scope?: "row" | "col" | "rowgroup" | "colgroup";
  abbr?: string;
}

export interface TextareaHTMLAttributes extends HTMLAttributes<HTMLTextAreaElement> {
  value?: string;
  defaultValue?: string;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  placeholder?: string;
  name?: string;
  rows?: number;
  cols?: number;
  minLength?: number;
  maxLength?: number;
  wrap?: "hard" | "soft" | "off";
  autoComplete?: string;
  autoFocus?: boolean;
  form?: string;
  bindValue?: Bindable<string>;
}

export interface TimeHTMLAttributes extends HTMLAttributes<HTMLTimeElement> {
  dateTime?: string;
}

export interface TrackHTMLAttributes extends HTMLAttributes<HTMLTrackElement> {
  default?: boolean;
  kind?: "subtitles" | "captions" | "descriptions" | "chapters" | "metadata";
  label?: string;
  src?: string;
  srcLang?: string;
}

export interface VideoHTMLAttributes extends HTMLAttributes<HTMLVideoElement> {
  src?: string;
  controls?: boolean;
  autoPlay?: boolean;
  loop?: boolean;
  muted?: boolean;
  preload?: "none" | "metadata" | "auto" | "";
  poster?: string;
  width?: number | string;
  height?: number | string;
  playsInline?: boolean;
  crossOrigin?: "anonymous" | "use-credentials" | "";
}

export interface SVGAttributes<T extends SVGElement = SVGElement> extends LoomElementAttributes<T> {
  xmlns?: string;
  viewBox?: string;
  preserveAspectRatio?: string;
  width?: number | string;
  height?: number | string;
  x?: number | string;
  y?: number | string;
  x1?: number | string;
  y1?: number | string;
  x2?: number | string;
  y2?: number | string;
  cx?: number | string;
  cy?: number | string;
  r?: number | string;
  rx?: number | string;
  ry?: number | string;
  dx?: number | string;
  dy?: number | string;
  d?: string;
  points?: string;
  pathLength?: number | string;
  transform?: string;
  fill?: string;
  fillOpacity?: number | string;
  "fill-opacity"?: number | string;
  fillRule?: "nonzero" | "evenodd" | "inherit";
  "fill-rule"?: "nonzero" | "evenodd" | "inherit";
  stroke?: string;
  strokeWidth?: number | string;
  "stroke-width"?: number | string;
  strokeLinecap?: "butt" | "round" | "square" | "inherit";
  "stroke-linecap"?: "butt" | "round" | "square" | "inherit";
  strokeLinejoin?: "miter" | "round" | "bevel" | "inherit";
  "stroke-linejoin"?: "miter" | "round" | "bevel" | "inherit";
  strokeDasharray?: string | number;
  "stroke-dasharray"?: string | number;
  strokeDashoffset?: string | number;
  "stroke-dashoffset"?: string | number;
  strokeOpacity?: number | string;
  "stroke-opacity"?: number | string;
  strokeMiterlimit?: number | string;
  "stroke-miterlimit"?: number | string;
  opacity?: number | string;
  clipPath?: string;
  "clip-path"?: string;
  clipRule?: "nonzero" | "evenodd" | "inherit";
  "clip-rule"?: "nonzero" | "evenodd" | "inherit";
  mask?: string;
  filter?: string;
  href?: string;
  offset?: number | string;
  stopColor?: string;
  "stop-color"?: string;
  stopOpacity?: number | string;
  "stop-opacity"?: number | string;
  gradientUnits?: "userSpaceOnUse" | "objectBoundingBox";
  gradientTransform?: string;
  textAnchor?: "start" | "middle" | "end" | "inherit";
  "text-anchor"?: "start" | "middle" | "end" | "inherit";
  dominantBaseline?: string;
  "dominant-baseline"?: string;
  fontSize?: number | string;
  "font-size"?: number | string;
  fontWeight?: number | string;
  "font-weight"?: number | string;
  fontFamily?: string;
  "font-family"?: string;
  markerStart?: string;
  markerMid?: string;
  markerEnd?: string;
  patternUnits?: "userSpaceOnUse" | "objectBoundingBox";
  patternContentUnits?: "userSpaceOnUse" | "objectBoundingBox";
  patternTransform?: string;
}

export namespace JSX {
  export type Element = LoomNode;

  export interface ElementChildrenAttribute {
    children: {};
  }

  export interface IntrinsicAttributes {}

  export interface IntrinsicElements {
    // HTML Elements
    a: AnchorHTMLAttributes;
    abbr: HTMLAttributes<HTMLElement>;
    address: HTMLAttributes<HTMLElement>;
    area: AreaHTMLAttributes;
    article: HTMLAttributes<HTMLElement>;
    aside: HTMLAttributes<HTMLElement>;
    audio: AudioHTMLAttributes;
    b: HTMLAttributes<HTMLElement>;
    base: BaseHTMLAttributes;
    bdi: HTMLAttributes<HTMLElement>;
    bdo: HTMLAttributes<HTMLElement>;
    blockquote: BlockquoteHTMLAttributes;
    body: HTMLAttributes<HTMLBodyElement>;
    br: HTMLAttributes<HTMLBRElement>;
    button: ButtonHTMLAttributes;
    canvas: CanvasHTMLAttributes;
    caption: HTMLAttributes<HTMLTableCaptionElement>;
    cite: HTMLAttributes<HTMLElement>;
    code: HTMLAttributes<HTMLElement>;
    col: ColHTMLAttributes;
    colgroup: ColHTMLAttributes;
    data: DataHTMLAttributes;
    datalist: HTMLAttributes<HTMLDataListElement>;
    dd: HTMLAttributes<HTMLElement>;
    del: ModHTMLAttributes;
    details: DetailsHTMLAttributes;
    dfn: HTMLAttributes<HTMLElement>;
    dialog: DialogHTMLAttributes;
    div: HTMLAttributes<HTMLDivElement>;
    dl: HTMLAttributes<HTMLDListElement>;
    dt: HTMLAttributes<HTMLElement>;
    em: HTMLAttributes<HTMLElement>;
    embed: EmbedHTMLAttributes;
    fieldset: FieldsetHTMLAttributes;
    figcaption: HTMLAttributes<HTMLElement>;
    figure: HTMLAttributes<HTMLElement>;
    footer: HTMLAttributes<HTMLElement>;
    form: FormHTMLAttributes;
    h1: HTMLAttributes<HTMLHeadingElement>;
    h2: HTMLAttributes<HTMLHeadingElement>;
    h3: HTMLAttributes<HTMLHeadingElement>;
    h4: HTMLAttributes<HTMLHeadingElement>;
    h5: HTMLAttributes<HTMLHeadingElement>;
    h6: HTMLAttributes<HTMLHeadingElement>;
    head: HTMLAttributes<HTMLHeadElement>;
    header: HTMLAttributes<HTMLElement>;
    hgroup: HTMLAttributes<HTMLElement>;
    hr: HTMLAttributes<HTMLHRElement>;
    html: HTMLAttributes<HTMLHtmlElement>;
    i: HTMLAttributes<HTMLElement>;
    iframe: IframeHTMLAttributes;
    img: ImgHTMLAttributes;
    input: InputHTMLAttributes;
    ins: ModHTMLAttributes;
    kbd: HTMLAttributes<HTMLElement>;
    label: LabelHTMLAttributes;
    legend: HTMLAttributes<HTMLLegendElement>;
    li: LiHTMLAttributes;
    link: LinkHTMLAttributes;
    main: HTMLAttributes<HTMLElement>;
    map: MapHTMLAttributes;
    mark: HTMLAttributes<HTMLElement>;
    menu: HTMLAttributes<HTMLMenuElement>;
    meta: MetaHTMLAttributes;
    meter: MeterHTMLAttributes;
    nav: HTMLAttributes<HTMLElement>;
    noscript: HTMLAttributes<HTMLElement>;
    object: ObjectHTMLAttributes;
    ol: OlHTMLAttributes;
    optgroup: OptgroupHTMLAttributes;
    option: OptionHTMLAttributes;
    output: OutputHTMLAttributes;
    p: HTMLAttributes<HTMLParagraphElement>;
    picture: HTMLAttributes<HTMLPictureElement>;
    pre: HTMLAttributes<HTMLPreElement>;
    progress: ProgressHTMLAttributes;
    q: BlockquoteHTMLAttributes;
    rp: HTMLAttributes<HTMLElement>;
    rt: HTMLAttributes<HTMLElement>;
    ruby: HTMLAttributes<HTMLElement>;
    s: HTMLAttributes<HTMLElement>;
    samp: HTMLAttributes<HTMLElement>;
    script: ScriptHTMLAttributes;
    search: HTMLAttributes<HTMLElement>;
    section: HTMLAttributes<HTMLElement>;
    select: SelectHTMLAttributes;
    slot: SlotHTMLAttributes;
    small: HTMLAttributes<HTMLElement>;
    source: SourceHTMLAttributes;
    span: HTMLAttributes<HTMLSpanElement>;
    strong: HTMLAttributes<HTMLElement>;
    style: StyleHTMLAttributes;
    sub: HTMLAttributes<HTMLElement>;
    summary: HTMLAttributes<HTMLElement>;
    sup: HTMLAttributes<HTMLElement>;
    table: HTMLAttributes<HTMLTableElement>;
    tbody: HTMLAttributes<HTMLTableSectionElement>;
    td: TableCellHTMLAttributes;
    template: HTMLAttributes<HTMLTemplateElement>;
    textarea: TextareaHTMLAttributes;
    tfoot: HTMLAttributes<HTMLTableSectionElement>;
    th: TableCellHTMLAttributes;
    thead: HTMLAttributes<HTMLTableSectionElement>;
    time: TimeHTMLAttributes;
    title: HTMLAttributes<HTMLTitleElement>;
    tr: HTMLAttributes<HTMLTableRowElement>;
    track: TrackHTMLAttributes;
    u: HTMLAttributes<HTMLElement>;
    ul: HTMLAttributes<HTMLUListElement>;
    var: HTMLAttributes<HTMLElement>;
    video: VideoHTMLAttributes;
    wbr: HTMLAttributes<HTMLElement>;

    // SVG Elements
    svg: SVGAttributes<SVGSVGElement>;
    animate: SVGAttributes<SVGElement>;
    animateMotion: SVGAttributes<SVGElement>;
    animateTransform: SVGAttributes<SVGElement>;
    circle: SVGAttributes<SVGCircleElement>;
    clipPath: SVGAttributes<SVGClipPathElement>;
    defs: SVGAttributes<SVGDefsElement>;
    desc: SVGAttributes<SVGDescElement>;
    ellipse: SVGAttributes<SVGEllipseElement>;
    feBlend: SVGAttributes<SVGFEBlendElement>;
    feColorMatrix: SVGAttributes<SVGFEColorMatrixElement>;
    feComponentTransfer: SVGAttributes<SVGFEComponentTransferElement>;
    feComposite: SVGAttributes<SVGFECompositeElement>;
    feConvolveMatrix: SVGAttributes<SVGFEConvolveMatrixElement>;
    feDiffuseLighting: SVGAttributes<SVGFEDiffuseLightingElement>;
    feDisplacementMap: SVGAttributes<SVGFEDisplacementMapElement>;
    feDistantLight: SVGAttributes<SVGFEDistantLightElement>;
    feDropShadow: SVGAttributes<SVGFEDropShadowElement>;
    feFlood: SVGAttributes<SVGFEFloodElement>;
    feFuncA: SVGAttributes<SVGFEFuncAElement>;
    feFuncB: SVGAttributes<SVGFEFuncBElement>;
    feFuncG: SVGAttributes<SVGFEFuncGElement>;
    feFuncR: SVGAttributes<SVGFEFuncRElement>;
    feGaussianBlur: SVGAttributes<SVGFEGaussianBlurElement>;
    feImage: SVGAttributes<SVGFEImageElement>;
    feMerge: SVGAttributes<SVGFEMergeElement>;
    feMergeNode: SVGAttributes<SVGFEMergeNodeElement>;
    feMorphology: SVGAttributes<SVGFEMorphologyElement>;
    feOffset: SVGAttributes<SVGFEOffsetElement>;
    fePointLight: SVGAttributes<SVGFEPointLightElement>;
    feSpecularLighting: SVGAttributes<SVGFESpecularLightingElement>;
    feSpotLight: SVGAttributes<SVGFESpotLightElement>;
    feTile: SVGAttributes<SVGFETileElement>;
    feTurbulence: SVGAttributes<SVGFETurbulenceElement>;
    filter: SVGAttributes<SVGFilterElement>;
    foreignObject: SVGAttributes<SVGForeignObjectElement>;
    g: SVGAttributes<SVGGElement>;
    image: SVGAttributes<SVGImageElement>;
    line: SVGAttributes<SVGLineElement>;
    linearGradient: SVGAttributes<SVGLinearGradientElement>;
    marker: SVGAttributes<SVGMarkerElement>;
    mask: SVGAttributes<SVGMaskElement>;
    metadata: SVGAttributes<SVGMetadataElement>;
    mpath: SVGAttributes<SVGElement>;
    path: SVGAttributes<SVGPathElement>;
    pattern: SVGAttributes<SVGPatternElement>;
    polygon: SVGAttributes<SVGPolygonElement>;
    polyline: SVGAttributes<SVGPolylineElement>;
    radialGradient: SVGAttributes<SVGRadialGradientElement>;
    rect: SVGAttributes<SVGRectElement>;
    set: SVGAttributes<SVGElement>;
    stop: SVGAttributes<SVGStopElement>;
    switch: SVGAttributes<SVGSwitchElement>;
    symbol: SVGAttributes<SVGSymbolElement>;
    text: SVGAttributes<SVGTextElement>;
    textPath: SVGAttributes<SVGTextPathElement>;
    tspan: SVGAttributes<SVGTSpanElement>;
    use: SVGAttributes<SVGUseElement>;
    view: SVGAttributes<SVGViewElement>;
  }
}
