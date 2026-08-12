import type { PagesFunction } from '@cloudflare/workers-types';

export const onRequest: PagesFunction = async () => {
  const body = {
    applinks: {
      apps: [],
      details: [
        {
          appID: 'HW8N8C46HG.red.sentry.messenger',
          paths: ['*']
        }
      ]
    },
    // App Clip 预设体验：NTAG424 连结可唤起 App Clip（未安装完整 App 时）。
    appclips: {
      apps: ['HW8N8C46HG.red.sentry.messenger.Clip']
    }
  };

  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'max-age=3600'
    }
  });
};
