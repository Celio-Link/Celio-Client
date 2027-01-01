export const environment = {
  production: true,
  server: [
    {
      apiUrl: 'wss://celio-server-us-staging.up.railway.app:443',
      sessionIdMin: 0,
      sessionIdMax: 4999
    },
    {
      apiUrl: 'wss://celio-server-asia-staging.up.railway.app:443',
      sessionIdMin: 5000,
      sessionIdMax: 9999
    }
  ]
};

