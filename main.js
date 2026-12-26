import {TerminalSession,Disconnected} from './vendor/src/session/index.js'
import {runApp} from './vendor/src/runtime/index.js'
import {stdioTransport} from './vendor/src/transport/stdio.js'
import {commander} from './commander.js'
const terminal=stdioTransport()
try{
  await runApp(new TerminalSession(terminal),commander,{left:process.argv[2],right:process.argv[3]})
}catch(e){if(!(e instanceof Disconnected))throw e}
finally{terminal.close()}
