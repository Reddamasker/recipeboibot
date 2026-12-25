// For the independent host monitor. Never open the application or its writers.
import {DatabaseSync} from 'node:sqlite';
import {fulfillmentSummary} from './family-fulfillment.js';
import {config} from './config.js';

const db=new DatabaseSync(config.databasePath,{readOnly:true});
try{
  db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000');
  process.stdout.write(JSON.stringify(fulfillmentSummary(db,Date.now(),process.argv[2]==='--private-alerts'))+'\n');
}finally{db.close();}
