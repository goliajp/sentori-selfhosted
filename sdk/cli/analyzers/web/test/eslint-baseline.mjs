import {Linter} from 'eslint';
import {readFileSync} from 'node:fs';
const request=JSON.parse(readFileSync(0,'utf8'));
const linter=new Linter();let findings=0;
const config=[{files:['**/*.js'],rules:Object.fromEntries(request.rules.map(name=>[name,'error'])),linterOptions:{noInlineConfig:true}}];
for(const file of request.files)findings+=linter.verify(readFileSync(file,'utf8'),config,{filename:file,allowInlineConfig:false}).length;
console.log(JSON.stringify({findings,files:request.files.length}));
