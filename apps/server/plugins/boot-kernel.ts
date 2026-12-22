import { defineNitroPlugin } from 'nitropack/runtime'
import { recordKernelDiagnostics } from '../lib/kernel-diagnostics'
import { getAgent, serverEnv } from '../lib/supervisor'

export default defineNitroPlugin(async (nitroApp) => {
  const { supervisor, gateway, gatewaySubscriptions } = getAgent()
  const closeDiagnostics = recordKernelDiagnostics(supervisor, serverEnv().dataDir)

  nitroApp.hooks.hook('close', async () => {
    gatewaySubscriptions.stop()
    await supervisor.dispose()
    await closeDiagnostics()
  })

  await gateway.bootstrap()
  gatewaySubscriptions.start()
})
