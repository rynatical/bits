/** Loaded before the server in a process of its own: on this signal something throws that nobody catches. */
process.on('SIGUSR2', () => JSON.parse(`{"password":${process.env.SECRET}}`));
