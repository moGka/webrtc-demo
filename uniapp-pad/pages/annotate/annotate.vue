<template>
  <view class="webview-wrap">
    <web-view v-if="targetUrl" :src="targetUrl" />
  </view>
</template>

<script setup>
import { ref } from 'vue';
import { onBackPress, onLoad, onReady, onUnload } from '@dcloudio/uni-app';

const targetUrl = ref('');
let lastBackAt = 0;

onLoad((options) => {
  if (options && options.url) {
    targetUrl.value = decodeURIComponent(options.url);
  }
  // #ifdef APP-PLUS
  try {
    plus.device.setWakelock(true);
    plus.navigator.setFullscreen(true);
  } catch (e) {
    console.warn('wakelock/fullscreen failed', e);
  }
  // #endif
});

onReady(() => {
  // #ifdef APP-PLUS
  setTimeout(() => {
    try {
      const current = plus.webview.currentWebview();
      const children = current && current.children ? current.children() : [];
      if (children.length > 0 && typeof children[0].setStyle === 'function') {
        children[0].setStyle({ bounce: 'none' });
      }
    } catch (e) {
      // ignore style error
    }
  }, 200);
  // #endif
});

onBackPress(() => {
  const now = Date.now();
  if (now - lastBackAt < 2000) {
    return false;
  }
  lastBackAt = now;
  uni.showToast({ title: '再按一次退出批注', icon: 'none' });
  return true;
});

onUnload(() => {
  // #ifdef APP-PLUS
  try {
    plus.device.setWakelock(false);
    plus.navigator.setFullscreen(false);
  } catch (e) {
    // ignore
  }
  // #endif
});
</script>

<style scoped>
.webview-wrap {
  width: 100%;
  height: 100vh;
  background-color: #0f172a;
}
</style>
