// First: on /import-batch this starts answering the UG tab right away.
import './lib/importbatch.svelte';
import { mount } from 'svelte';
import './app.css';
import App from './App.svelte';
import { installPrintHook } from './lib/print';
import { registerServiceWorker } from './lib/pwa.svelte';
import { installChrome } from './lib/chrome.svelte';

installPrintHook();
installChrome();
registerServiceWorker();

export default mount(App, { target: document.getElementById('app')! });
