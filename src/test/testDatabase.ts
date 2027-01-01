import os from 'os';
import path from 'path';

// Test files run at the same time. Each gets its own database file, away from the one the local server uses.
process.env.DB_FILE_PATH = path.join(os.tmpdir(), 'solvance-tests', `${process.pid}-${Date.now()}.json`);
