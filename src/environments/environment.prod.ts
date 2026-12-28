export const environment = {
  production: true,
  server: [
    {
      apiUrl: 'wss://celio-server.up.railway.app:443',
      sessionIdMin: 0,
      sessionIdMax: 4999
    },
    {
      apiUrl: 'wss://celio-server.up.railway.app:443',
      sessionIdMin: 5000,
      sessionIdMax: 9999
    }
  ]
};
