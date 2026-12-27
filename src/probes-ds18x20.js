/*
 * Beerware License
 * ----------------
 * As long as you retain this notice, you can do whatever you want with 
 * this stuff. If we meet someday, and you think this stuff is worth it, 
 * you can buy me a beer in return.
 */

/** 
 @const
 @desc Definitions for all temperature probes.
 @property {string} name - Unique pump name.
 @property {string} id - Unique device ID.
 @property {number} prevValue - Previous measurement.
 @property {function} publishTemp - Subscription callback.
 */

 module.exports = [
	{name:"Temp Glycol",	id:'28-000007519802', value:null, prevValue:null, publishTemp:()=>false, compensate:x=>x},

	{name:"Temp Kettle",	id:'28-00000751bbce', value:null, prevValue:null, publishTemp:()=>false, compensate:x=>x},
	{name:"Temp Fermenter",	id:'28-0000071f5017', value:null, prevValue:null, publishTemp:()=>false, compensate:x=>x},
//	{name:"BAD Temp Mash",		id:'28-0000069be682', value:null, prevValue:null, publishTemp:()=>false, compensate:x=>x},
	{name:"Temp Mash",		id:'28-000000c04348', value:null, prevValue:null, publishTemp:()=>false, compensate:x=>x},
//	{name:"BAD Temp Glycol",id:'28-ab0e2e346461', value:null, prevValue:null, publishTemp:()=>false, compensate:x=>x},
	{name:"Temp Ambient",	id:'28-0000006a79e8', value:null, prevValue:null, publishTemp:()=>false, compensate:x=>x},
];

