// Every race test again, with surges on. The flag must be set before the file is read.
process.env.RACES_WITH_SURGE = 'true';
await import('./dispatch-races.test.js');
