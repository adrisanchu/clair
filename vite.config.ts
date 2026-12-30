import tailwindcss from '@tailwindcss/vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

// DEV_HTTPS=1 (npm run dev:https / dev:test:https) serves the dev server over https with a
// self-signed certificate: Enable Banking only redirects back to https URLs, so bank sync needs it
// locally. Plain `npm run dev` is unchanged.
const https = process.env.DEV_HTTPS === '1';

export default defineConfig({
	plugins: [tailwindcss(), sveltekit(), ...(https ? [basicSsl({ name: 'clair-dev' })] : [])]
});
