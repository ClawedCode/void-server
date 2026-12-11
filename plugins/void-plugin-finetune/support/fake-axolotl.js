// A stand-in for `axolotl train <config.yml>` used by the tests and by the plugin's fake-trainer seam
// (VOID_FINETUNE_FAKE_TRAINER=1). It trains nothing: it prints progress lines shaped like the real trainer's,
// writes a placeholder adapter into output_dir and exits. The base model id picks the behaviour:
//   .../fail  prints a few steps, then exits 1
//   .../slow  prints a step every 200 ms for a minute (for cancel and restart tests)
//   anything else prints 5 steps and exits 0
const fs = require('fs')
const path = require('path')

const configPath = process.argv[2]
const config = fs.readFileSync(configPath, 'utf8')
const field = (name) => (config.match(new RegExp(`^${name}: "([^"]*)"$`, 'm')) || [])[1] || ''
const baseModel = field('base_model')
const outputDir = path.resolve(path.dirname(configPath), field('output_dir'))

const mode = baseModel.endsWith('/fail') ? 'fail' : baseModel.endsWith('/slow') ? 'slow' : 'ok'
const total = mode === 'slow' ? 300 : 5
const delay = mode === 'slow' ? 200 : 20

console.log(`[fake-axolotl] loading ${baseModel}`)
console.log('Tokenizing Prompts (num_proc=1): 100%|##########| 10/10 [00:00<00:00]')

let step = 0
const tick = () => {
  step += 1
  const pct = Math.round((step / total) * 100)
  process.stdout.write(`${String(pct).padStart(3)}%|#         | ${step}/${total} [00:0${step % 10}<00:10,  1.00it/s]\n`)
  console.log(`{'loss': ${(2 - step * 0.1).toFixed(4)}, 'grad_norm': 0.5, 'learning_rate': 0.0002, 'epoch': ${(step / total).toFixed(2)}}`)
  if (mode === 'fail' && step === 2) {
    console.error('RuntimeError: CUDA out of memory (fake)')
    process.exit(1)
  }
  if (step < total) return setTimeout(tick, delay)
  fs.mkdirSync(outputDir, { recursive: true })
  fs.writeFileSync(path.join(outputDir, 'adapter_config.json'), JSON.stringify({ peft_type: 'LORA', r: 16 }))
  fs.writeFileSync(path.join(outputDir, 'adapter_model.safetensors'), 'fake')
  console.log("{'train_runtime': 1.0, 'train_loss': 1.7, 'epoch': 1.0}")
  process.exit(0)
}
setTimeout(tick, delay)
