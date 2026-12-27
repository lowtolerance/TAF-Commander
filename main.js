import {launch,options} from './local-host.js'
import {commander} from './commander.js'
const settings=options(process.argv.slice(2))
await launch(commander,{left:settings.args[0],right:settings.args[1]},settings)
