<template>
  <view class="shell">
    <view class="card">
      <view class="badge">uni-app 薄壳 · &lt;web-view&gt; 实时批注</view>
      <text class="title">连接 Web 复核主控端</text>
      <text class="desc">
        使用平板原生扫码直接打开批注页，或输入局域网服务器地址与 6 位配对码。
      </text>

      <button class="btn-primary" @click="scanAndOpen">
        扫码连接 Web 端
      </button>

      <view class="divider">或手动配对</view>

      <view class="field">
        <text class="label">服务器地址</text>
        <input
          v-model="serverUrl"
          class="input"
          type="text"
          placeholder="http://10.0.1.44:5173"
        />
      </view>

      <view class="field">
        <text class="label">6 位配对码</text>
        <input
          v-model="pairCode"
          class="input code-input"
          type="text"
          maxlength="6"
          placeholder="例如：AB3K9P"
        />
      </view>

      <button class="btn-outline" @click="connectByCode">
        使用配对码连接
      </button>

      <button class="btn-ghost" @click="openPadDirectly">
        直接打开 /pad 页面
      </button>

      <view class="tip">
        <text>
          联调提示：Android &lt;web-view&gt; 默认会拦截自签名 HTTPS 证书，请电脑端跑 pnpm dev（纯 HTTP）再连接；生产环境使用正规 CA HTTPS 域名即可。
        </text>
      </view>
    </view>
  </view>
</template>

<script setup>
import { ref } from 'vue';
import { onLoad } from '@dcloudio/uni-app';

const STORAGE_KEY = 'inkpad_server_url';
const serverUrl = ref('http://10.0.1.44:5173');
const pairCode = ref('');

onLoad(() => {
  try {
    const saved = uni.getStorageSync(STORAGE_KEY);
    if (saved) serverUrl.value = saved;
  } catch (e) {
    // ignore storage error
  }
});

function normalizeBase(raw) {
  return String(raw || '').trim().replace(/\/+$/, '');
}

function saveServerBase(base) {
  try {
    uni.setStorageSync(STORAGE_KEY, base);
  } catch (e) {
    // ignore
  }
}

function navigateToAnnotate(targetUrl) {
  uni.navigateTo({
    url: `/pages/annotate/annotate?url=${encodeURIComponent(targetUrl)}`,
  });
}

function scanAndOpen() {
  uni.scanCode({
    onlyFromCamera: false,
    scanType: ['qrCode'],
    success(res) {
      const text = String(res.result || '').trim();
      if (!/^https?:\/\//i.test(text)) {
        uni.showToast({ title: '二维码不是有效的 http/https 链接', icon: 'none' });
        return;
      }
      navigateToAnnotate(text);
    },
    fail() {
      uni.showToast({ title: '已取消扫码或无相机权限', icon: 'none' });
    },
  });
}

function connectByCode() {
  const base = normalizeBase(serverUrl.value);
  const code = String(pairCode.value || '').trim().toUpperCase();
  if (!/^https?:\/\//i.test(base)) {
    uni.showToast({ title: '请填写完整的 http/https 服务器地址', icon: 'none' });
    return;
  }
  if (code.length < 4) {
    uni.showToast({ title: '请输入 6 位配对码', icon: 'none' });
    return;
  }
  saveServerBase(base);
  const target = `${base}/pad?code=${encodeURIComponent(code)}&api=${encodeURIComponent(base)}`;
  navigateToAnnotate(target);
}

function openPadDirectly() {
  const base = normalizeBase(serverUrl.value);
  if (!/^https?:\/\//i.test(base)) {
    uni.showToast({ title: '请填写完整的 http/https 服务器地址', icon: 'none' });
    return;
  }
  saveServerBase(base);
  navigateToAnnotate(`${base}/pad`);
}
</script>

<style scoped>
.shell {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40rpx;
  background-color: #0f172a;
}

.card {
  width: 100%;
  max-width: 720rpx;
  background-color: #ffffff;
  color: #0f172a;
  border-radius: 28rpx;
  padding: 44rpx;
  display: flex;
  flex-direction: column;
  gap: 24rpx;
}

.badge {
  align-self: flex-start;
  font-size: 22rpx;
  font-weight: 600;
  color: #1d4ed8;
  background-color: #eff6ff;
  padding: 8rpx 18rpx;
  border-radius: 999rpx;
}

.title {
  font-size: 40rpx;
  font-weight: 700;
  color: #0f172a;
}

.desc {
  font-size: 26rpx;
  line-height: 1.5;
  color: #475569;
}

.divider {
  text-align: center;
  font-size: 24rpx;
  color: #94a3b8;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 10rpx;
}

.label {
  font-size: 24rpx;
  font-weight: 600;
  color: #334155;
}

.input {
  height: 84rpx;
  padding: 0 24rpx;
  border: 2rpx solid #cbd5e1;
  border-radius: 14rpx;
  background-color: #f8fafc;
  font-size: 28rpx;
  color: #0f172a;
}

.code-input {
  text-align: center;
  letter-spacing: 8rpx;
  font-weight: 700;
  font-size: 34rpx;
}

.btn-primary {
  background-color: #2563eb;
  color: #ffffff;
  border-radius: 16rpx;
  font-size: 30rpx;
  font-weight: 600;
  padding: 18rpx 0;
  border: none;
}

.btn-outline {
  background-color: #eff6ff;
  color: #1d4ed8;
  border: 2rpx solid #93c5fd;
  border-radius: 16rpx;
  font-size: 28rpx;
  font-weight: 600;
  padding: 16rpx 0;
}

.btn-ghost {
  background-color: #f8fafc;
  color: #334155;
  border: 2rpx solid #e2e8f0;
  border-radius: 16rpx;
  font-size: 26rpx;
  padding: 14rpx 0;
}

.tip {
  background-color: #fffbeb;
  border: 2rpx dashed #fcd34d;
  border-radius: 14rpx;
  padding: 18rpx;
  font-size: 22rpx;
  line-height: 1.5;
  color: #92400e;
}
</style>
