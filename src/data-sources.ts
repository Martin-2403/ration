/**
 * Where the figures on screen come from, and the notice each source asks for
 * (#78). Three sources for three different reasons:
 *
 * - **Open Food Facts** — a licence. Figures shown from it are a Produced Work
 *   under ODbL §4.3, which requires a notice naming the database and its licence
 *   (#21). Its terms of use ask for a link to the site, or to the product page
 *   when one product's data is shown — which the scan step does (#174).
 * - **EFSA** — a permission notice. Its upper-limit overview says "Reproduction
 *   is authorised provided the source is acknowledged" (#17).
 * - **Regulation (EU) No 1169/2011** — honesty, not a licence. Legislation needs
 *   no permission, but a reference target should read as the EU's figure rather
 *   than the app's (§3, #16).
 *
 * The citations repeat the ones `data/rdi.ts` records beside the figures, which
 * stays the record of what was transcribed from where.
 *
 * The list is data: a source is one entry with a predicate over what a view
 * shows. The BLS generic table joins as a further entry when #175 wires it.
 *
 * Static text and links only — nothing here fetches anything (§10).
 */
import type { NutrientTotal, NutrientValue, ResolvedTarget } from './data/nutrients'
import { hasNoData } from './nutrient-display'
import { DBCL_URL, ODBL_URL, OFF_SITE_URL } from './off'

/**
 * EFSA, *Overview on Tolerable Upper Intake Levels*, Version 11 (August 2025),
 * as cited in `data/rdi.ts`.
 */
export const EFSA_UL_URL =
  'https://www.efsa.europa.eu/sites/default/files/2024-05/ul-summary-report.pdf'

/** Regulation (EU) No 1169/2011 on EUR-Lex, CELEX 32011R1169, as cited in `data/rdi.ts`. */
export const EU_1169_URL = 'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32011R1169'

/** The Settings section with the full notices, which the footer lines link to. */
export const DATA_SOURCES_SECTION_ID = 'data-sources'
export const DATA_SOURCES_HASH = `#${DATA_SOURCES_SECTION_ID}`

/**
 * What a view shows for one nutrient: the figure, and what it is drawn against.
 * The same fields as a `NutrientEvaluation`, so the evaluation passes its rows
 * as they are; the day passes intake alone, since it compares against nothing.
 */
export interface ShownFigure {
  intake: NutrientTotal
  /** The target as shown — already scaled by the caller, like NutrientBar's. */
  target?: number
  /** The upper limit as shown, scaled the same way. */
  limit?: number
  origin?: ResolvedTarget['origin']
}

/**
 * A single value on screen — a food's per-100 g figure, a slot's kcal — in the
 * shape `sourcesFor` reads. A known value is one contributor of its source; an
 * `unknown` one is a contributor with no data, never a zero from anywhere (§3).
 */
export function shownValue(value: NutrientValue | undefined): ShownFigure[] {
  if (!value) return []
  if (value.source === 'unknown') return [{ intake: { amount: 0, bySource: {}, missing: 1 } }]

  return [
    { intake: { amount: value.value, bySource: { [value.source]: value.value }, missing: 0 } },
  ]
}

/**
 * A run of notice text: plain, or a link out. `text` is an i18n key, so the
 * words stay in the locale files (§14). In pieces because the links sit
 * mid-sentence and `t` returns text — the scan step's notice does the same.
 */
export interface NoticePart {
  text: `dataSources.${string}`
  href?: string
}

export type DataSourceId = 'off' | 'efsa' | 'eu-1169'

export interface DataSource {
  id: DataSourceId
  /** i18n key for the source's name, the heading of its Settings entry. */
  name: `dataSources.${string}`
  /** The footer line on Day and Evaluation. */
  short: readonly NoticePart[]
  /** The Settings entry, one array per paragraph. */
  full: readonly (readonly NoticePart[])[]
  /** Whether this figure, as shown, carries something from this source. */
  shows: (figure: ShownFigure) => boolean
}

/**
 * Whether the figure is drawn against a target, under the same conditions as
 * NutrientBar: a row with no data shows neither its target nor its limit, and a
 * target of zero is not a target. A limit only ever appears beside a target.
 */
function isCompared(figure: ShownFigure): boolean {
  return !hasNoData(figure.intake) && figure.target !== undefined && figure.target > 0
}

const part = (text: NoticePart['text'], href?: string): NoticePart => ({ text, href })

/**
 * ODbL §4.3's notice, in the form the licence gives: "Contains information from
 * DATABASE NAME, which is made available here under the Open Database License
 * (ODbL)". The same sentence in the footer and in Settings.
 */
const OFF_NOTICE: readonly NoticePart[] = [
  part('dataSources.off.notice.before'),
  part('dataSources.off.notice.off', OFF_SITE_URL),
  part('dataSources.off.notice.middle'),
  part('dataSources.off.notice.odbl', ODBL_URL),
  part('dataSources.off.notice.after'),
]

/** In the order the footer lists them. */
export const DATA_SOURCES: readonly DataSource[] = [
  {
    id: 'off',
    name: 'dataSources.off.name',
    short: OFF_NOTICE,
    full: [
      OFF_NOTICE,
      [
        part('dataSources.off.contents.before'),
        part('dataSources.off.contents.dbcl', DBCL_URL),
        part('dataSources.off.contents.after'),
      ],
      [part('dataSources.off.use')],
    ],
    // bySource holds only known contributions, so a key is a value OFF supplied —
    // a measured zero included (§3). `unknown` is never a key.
    shows: (figure) =>
      Object.keys(figure.intake.bySource).some((source) => source.startsWith('off-')),
  },
  {
    id: 'efsa',
    name: 'dataSources.efsa.name',
    short: [
      part('dataSources.efsa.short.before'),
      part('dataSources.efsa.short.title', EFSA_UL_URL),
      part('dataSources.efsa.short.after'),
    ],
    full: [
      [
        part('dataSources.efsa.full.before'),
        part('dataSources.efsa.full.title', EFSA_UL_URL),
        part('dataSources.efsa.full.after'),
      ],
      [part('dataSources.efsa.permission')],
      [part('dataSources.efsa.use')],
    ],
    shows: (figure) => isCompared(figure) && figure.limit !== undefined && figure.limit > 0,
  },
  {
    id: 'eu-1169',
    name: 'dataSources.eu1169.name',
    short: [
      part('dataSources.eu1169.short.before'),
      part('dataSources.eu1169.short.title', EU_1169_URL),
      part('dataSources.eu1169.short.after'),
    ],
    full: [
      [
        part('dataSources.eu1169.full.before'),
        part('dataSources.eu1169.full.title', EU_1169_URL),
        part('dataSources.eu1169.full.after'),
      ],
      [part('dataSources.eu1169.use')],
    ],
    // A user's own goal cites nothing: it is their figure.
    shows: (figure) => isCompared(figure) && figure.origin === 'reference',
  },
]

/**
 * The sources behind what a view shows, in list order. Empty when nothing shown
 * draws on any of them, and the view then renders no line at all.
 */
export function sourcesFor(figures: readonly ShownFigure[]): DataSource[] {
  return DATA_SOURCES.filter((source) => figures.some(source.shows))
}
