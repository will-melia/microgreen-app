import { SeedBatches as Batches, useCrops } from './Grow.jsx'
import { PageHead } from './ui.jsx'

// Seed batches: one row per bag of seed, with what is left and how many trays it will still sow.
export default function SeedBatchesPage() {
  const crops = useCrops()
  return (
    <div className="dash">
      <PageHead title="Seed batches" sub="Every bag of seed: what it cost, what is left, and how many trays it will still sow." />
      <section className="card grow-card"><Batches crops={crops} /></section>
    </div>
  )
}
