/**
 * `npm run dev:lan`: the dev server over HTTPS on the local network, for trying
 * the barcode scanner on a phone (#173).
 *
 * The camera needs a secure context, and a phone reaches the dev server by IP
 * rather than as localhost, so plain `dev` gives it no camera. The certificate
 * is self-signed, so the phone has to accept a warning once.
 *
 * A config of its own rather than a flag in vite.config.ts, so `dev`, `build`
 * and the tests never load the plugin.
 */
import { mergeConfig } from 'vite'
import basicSsl from '@vitejs/plugin-basic-ssl'

import baseConfig from './vite.config'

export default mergeConfig(baseConfig, { plugins: [basicSsl()] })
