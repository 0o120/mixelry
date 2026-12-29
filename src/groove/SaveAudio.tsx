import { Btn, type Props } from '../ui/common'
import { addTemplate, template } from './project'
import type { GrooveSlot } from './state'

export function SaveAudioGroove({
  u,
  name,
  measure,
  disabled,
}: Props & { name: string; measure: () => GrooveSlot[]; disabled: boolean }) {
  return (
    <Btn
      title="Save detected groove"
      disabled={disabled || u.files.readOnly || !!u.audition}
      onClick={() => {
        try {
          const entry = template(name.slice(0, 95) + ' · beat grid', 'audio', 240, measure())
          const head = u.project.head
          u.edit('Save detected groove', (song) => addTemplate(song, entry))
          if (u.project.head !== head) u.open('groove')
        } catch (error) {
          u.warn(error)
        }
      }}
    >
      Save detected groove
    </Btn>
  )
}
