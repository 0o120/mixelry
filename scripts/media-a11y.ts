import AxeBuilder from '@axe-core/playwright'
import { expect, type Page, type TestInfo } from '@playwright/test'

export async function accessibleMedia(page: Page, info: TestInfo, selector = 'dialog[open]') {
  if (info.project.name !== 'chrome' && info.project.name !== 'chromium') return
  const report = await new AxeBuilder({ page })
    .include(selector)
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(
    report.violations.map((v) => [v.id, v.nodes.map((n) => [n.target, n.html, n.failureSummary])]),
  ).toEqual([])
}
