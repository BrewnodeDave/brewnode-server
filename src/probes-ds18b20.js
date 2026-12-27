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
	{name:"Temp Kettle",			id:'28-00000751BBCE', prevValue:null, publishTemp:null, compensate:x=>x},
	{name:"Temp UniTank",  	id:'28-AB0E2E346461', prevValue:null, publishTemp:null, compensate:x=>x},
	{name:"Temp SS",  		id:'28-0000006A79E8', prevValue:null, publishTemp:null, compensate:x=>x},
	{name:"Temp Mash",			id:'28-0000069BE682', prevValue:null, publishTemp:null, compensate:x=>x},
	{name:"Temp Glycol",			id:'28-0000071F5017', prevValue:null, publishTemp:null, compensate:x=>x},
];

