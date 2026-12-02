// Wires the daisyUI parts the banner uses (#101): a site whose `@plugin "daisyui"` has an
// `include:` list without button, card, toggle, badge or link (checkbox too with an embed), or an
// `exclude:` list with one, gets them added to (or removed from) that list. Read from the files, not
// the report, so a report stored before detect read the block is handled the same way. Refused when
// the site uses one of those class names itself (daisyUI's card would restyle the site's own
// cards), when there is more than one `@plugin "daisyui"`, or when there is none.
import type { Report } from '../types'
import { siteCssPaths, siteMarkupTexts } from '../detect/css'
import { daisyuiListEdits, neededParts, PARTS, readDaisyuiPlugin } from '../lib/daisyui'
import type { Planner } from './engine'

const TARGET = 'css daisyui'
const PLUGIN = /@plugin\s+["']daisyui["']/

export function wireDaisyui(planner: Planner, report: Pick<Report, 'css' | 'services'>): void {
  const files = planner.files
  const paths = siteCssPaths(files, report.css.entry)
  const texts = paths.map((p) => files.read(p))
  const plugin = readDaisyuiPlugin(texts, siteMarkupTexts(files))
  if (!plugin.plugin) {
    planner.refuse(report.css.entry ?? '', TARGET, 'daisyui is installed but no CSS file loads it: add @plugin "daisyui" by hand')
    return
  }
  const missing = neededParts(plugin.missing, report.services.length > 0)
  if (missing.length === 0) return
  if (plugin.blocks !== 1) {
    planner.refuse('', TARGET, `${plugin.blocks} @plugin "daisyui" blocks: add ${missing.join(', ')} to the right one by hand`)
    return
  }
  const file = paths[texts.findIndex((t) => PLUGIN.test(t.replace(/\/\*[\s\S]*?\*\//g, '')))]!
  const own = plugin.ownClasses.filter((c) => missing.some((p) => PARTS[p].base === c))
  if (own.length > 0) {
    planner.refuse(
      file,
      TARGET,
      `the site uses ${own.map((c) => `.${c}`).join(', ')} itself, which daisyUI would restyle: add ${missing.join(', ')} by hand, with the clashing part scoped to the banner`,
    )
    return
  }
  for (const edit of daisyuiListEdits(files.read(file), missing)) {
    planner.target(
      `${TARGET} ${edit.option}`,
      file,
      () => false,
      () => [{ start: edit.start, end: edit.end }],
      () => edit.text,
      'replace',
    )
  }
}
