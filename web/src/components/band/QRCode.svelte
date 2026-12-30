<script lang="ts">
  import { encodeQR, qrPath } from '../../lib/band/qr';

  let { text, size = 176 }: { text: string; size?: number } = $props();
  let grid = $derived(encodeQR(text));
  let n = $derived(grid.length);
</script>

<!-- Dark modules on white with the quiet zone, whatever the theme: phones read it either way. -->
<svg class="qr" width={size} height={size} viewBox="-4 -4 {n + 8} {n + 8}" role="img" aria-label="QR code for {text}" shape-rendering="crispEdges">
  <rect x="-4" y="-4" width={n + 8} height={n + 8} fill="#fff" rx="2" />
  <path d={qrPath(grid)} fill="#111" />
</svg>

<style>
  .qr {
    display: block;
    border-radius: 12px;
  }
</style>
