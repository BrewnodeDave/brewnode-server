/*
 * Beerware License
 * ----------------
 * As long as you retain this notice, you can do whatever you want with 
 * this stuff. If we meet someday, and you think this stuff is worth it, 
 * you can buy me a beer in return.
 */

const pumps = require('./pump-service.js');
const brewlog = require('../brewstack/common/brewlog.js');
const broker = require('../broker.js');
const publish = require('../publish.js');
const therm = require('./temp-service.js');
const glycolHeater = require('./glycol-heater-service.js');
const glycolChiller = require('./glycol-chiller-service.js');

let _simulationSpeed = null;


/**
 * Executes an array of functions that return promises in series, ensuring
 * that each function is executed only after the previous one has resolved.
 * The results of each promise are collected into a single array.
 *
 * @param {Array<Function>} funcs - An array of functions, each returning a promise.
 * @returns {Promise<Array>} A promise that resolves to an array containing the results
 * of all the promises, in the same order as the input functions.
 */
const promiseSerial = funcs =>
  funcs.reduce((promise, f) =>
    promise.then(result => f().then(Array.prototype.concat.bind(result))),
    Promise.resolve([]))

const doSteps = steps => promiseSerial(steps.map(doStep));

const GLYCOL_TEMPNAME = "Temp Glycol";
const UNITANK_TEMPNAME = "Temp UniTank";

const FERMENTER_OVERSHOOT = 0.1;
const FERMENTER_START_OFFSET = 0.5;
const FERMENTER_STOP_OFFSET = 0.2;
const GLYCOL_HEATER_START_OFFSET = 0.3;
const HEATING_GLYCOL_OFFSET = 5;

let glycolTempListener;
let glycolInterval = null;

let glycolTemp;
const setGlycolTemp = t => {
	glycolTemp = t;
}		
const getGlycolTemp = () => {
	return glycolTemp;
}			

const glycolFermentTempChange = value => setGlycolTemp(value);
				
const hrsecs = hrtime => hrtime[0] + hrtime[1] / 1E9;

function timeToText(prefix, secs){
	const mins = Math.trunc(secs / 60);
	const hours = Math.trunc(secs / (60 * 60));
	const days = Math.trunc(secs / (60 * 60 * 24));

	let timeString = prefix;
        const MINS_PER_HOUR = 60;
        const SECS_PER_MIN = 60;
        const HOURS_PER_DAY = 24;
        const hour = Math.trunc(hours - (days  * HOURS_PER_DAY));
        const min = Math.trunc(mins  - (hours * MINS_PER_HOUR));
        const sec = Math.trunc(secs  - (mins  * SECS_PER_MIN));
	if (days > 0){
		timeString += ` ${days}d`;
		timeString += ` ${hour}h`;
		timeString += ` ${min}m`;
	}else{
		if (hours > 0){
			timeString += ` ${hours}h`;
			timeString += ` ${min}m`;
		}else if (mins > 0){
			timeString += ` ${mins}m`;
		} else {
			timeString += ` ${sec}s`;
		}			
	}
	console.log(timeString);
	publish.progressPublish(timeString);
}

//Circulate until ferment temp is reached
function pumpOnOff(chillStep, desiredFermentTemp, currentFermentTemp, control, fermentDone, msToGo2, timeAtTemp, prevTimeAtTemp) {

	console.log("pumpOnOff",{chillStep},{desiredFermentTemp}, {currentFermentTemp}, {msToGo2}, {timeAtTemp}, {prevTimeAtTemp});
	if (msToGo2 === null) {
		return;
	}

	const reached = (chillStep)
		? currentFermentTemp < (desiredFermentTemp + FERMENTER_OVERSHOOT)
		: currentFermentTemp >= (desiredFermentTemp + FERMENTER_STOP_OFFSET);
console.log({reached},{chillStep});
	const secsToGo = Math.trunc(msToGo2 / 1000);
	const nsToGo = (msToGo2 * 1E6);
	const hrTime = [secsToGo, nsToGo - (secsToGo * 1E9)];
	// timeToText(`Fermentation(${desiredFermentTemp}C)=`, hrsecs(hrTime));

	
	if (reached) {
		control.running = false;
		control.previousStartDemand = false;
		//Reached ferment temp
		timeAtTemp = process.hrtime();
	        
		const secsAtTemp = hrsecs(timeAtTemp);	
	    const prevSecsAtTemp = hrsecs(prevTimeAtTemp);	
		
		let delta2 = 1000 * (secsAtTemp - prevSecsAtTemp);

		prevTimeAtTemp = timeAtTemp;
		msToGo2 -= delta2;
		msToGo2 = (msToGo2 < 0) ? 0 : msToGo2;
		

		pumps.off(pumps.chillPumpName);

		const secsToGo = Math.trunc(msToGo2 / 1000);
		const nsToGo = (msToGo2 * 1E6);
		const hrTime = [secsToGo, nsToGo - (secsToGo * 1E9)];
		timeToText(`Ferment(${desiredFermentTemp}C)=`, hrsecs(hrTime));
		if (msToGo2 <= 0) {
			console.log("Fermentation Step Done");
			fermentDone();
		}
	
	
	} else {
		const startDemand = chillStep
			? currentFermentTemp >= desiredFermentTemp + FERMENTER_START_OFFSET
			: currentFermentTemp <= desiredFermentTemp - FERMENTER_START_OFFSET;
		const glycolSuitable = chillStep
			? currentFermentTemp >= getGlycolTemp()
			: currentFermentTemp < getGlycolTemp();
		if ((control.running || (startDemand && control.previousStartDemand)) && glycolSuitable) {
			pumps.on(pumps.chillPumpName);
			control.running = true;
		} else if (control.running && !glycolSuitable) {
			pumps.off(pumps.chillPumpName);
			control.running = false;
		}
		control.previousStartDemand = startDemand;
	}


}

module.exports = {
	doSteps,

	start: async function start(simulationSpeed) {
		_simulationSpeed = simulationSpeed;
		setGlycolTemp(await therm.getTemp(GLYCOL_TEMPNAME));
		const fermentTemp = await therm.getFermenterTemp();
		glycolTempListener = broker.subscribe(GLYCOL_TEMPNAME, glycolFermentTempChange);
		return fermentTemp;
	},

	stop: function () {
		return new Promise((resolve, reject) => {	
			_simulationSpeed = null;
			broker.unSubscribe(glycolTempListener);
			
			clearInterval(glycolInterval);
			glycolInterval = null;
			
			glycolChiller.switchOff();
			glycolHeater.switchOff();
			
			pumps.off(pumps.chillPumpName);

			// brewfather.stop();
			brewlog.warn("glycol-ferment.js", "stopped");
			resolve();
		});
	},
}

//This needs to be self contained to allow ferment steps
function doStep(step) {	
	return (fermenter) => 
	  new Promise(async (resolve, reject) => {
		const {stepTemp:tempC, stepTime:days} = JSON.parse(step);

		let pumpInterval = null;
		const totalMins = days * 24 * 60 / _simulationSpeed;
		const totalms = totalMins * 60 * 1000;
		let msToGo = totalms;
		let timeAtTemp, prevTimeAtTemp;
		const desiredFermentTemp = parseInt(tempC,10);

		let tempAmbient, fermentTemp;
		try {
			tempAmbient = await therm.getAmbientTemp();
			await therm.getTemp(GLYCOL_TEMPNAME);
			fermentTemp = await therm.getFermenterTemp();
		} catch (err) {
			pumps.off(pumps.chillPumpName);
			reject(err);
			return;
		}
		const chillStep = (desiredFermentTemp < tempAmbient); 
		const control = {
			running: false,
			previousStartDemand: chillStep
				? fermentTemp >= desiredFermentTemp + FERMENTER_START_OFFSET
				: fermentTemp <= desiredFermentTemp - FERMENTER_START_OFFSET
		};

		pumpInterval = setInterval(() => {
			therm.getFermenterTemp()
			.then(t => {
				pumpOnOff(chillStep, desiredFermentTemp, t, control, (x) => {
					//clearInterval(pumpInterval);
					brewlog.info("Step Complete");
					clearInterval(glycolInterval);
					clearInterval(pumpInterval);

					glycolInterval = null;
					glycolChiller.switchOff();
					glycolHeater.switchOff();
					pumps.off(pumps.chillPumpName);

					resolve(x);
				}, msToGo, timeAtTemp, prevTimeAtTemp)
			}).catch(err => {
				control.running = false;
				control.previousStartDemand = false;
				pumps.off(pumps.chillPumpName);
				brewlog.error("glycol-service", `Fermenter temperature read failed: ${err.message}`);
			});
		}, 60 * 1000 / _simulationSpeed);

		//glycolTempListener = broker.subscribe(GLYCOL_TEMPNAME, glycolFermentTempChange);
		if (chillStep) {
				clearInterval(glycolInterval);
				glycolInterval = null;
				glycolHeater.switchOff();
				glycolChiller.switchOn();
		}else{
			const reached  = fermentTemp >= (desiredFermentTemp - FERMENTER_OVERSHOOT);
			glycolChiller.switchOff();
			glycolInterval = maintainGlycolTemp(desiredFermentTemp);			
		}

		// msTotal = totalms;
		timeAtTemp = process.hrtime();
		prevTimeAtTemp = process.hrtime();
	  });
}

function maintainGlycolTemp(temp) {
	const desiredTemp = parseInt(temp,10) + HEATING_GLYCOL_OFFSET;
	const targetTemp = Math.round(desiredTemp * 10) / 10;	
    brewlog.info(`maintainGlycolTemp=${desiredTemp}`);
	
	return setInterval(() => {
		if (getGlycolTemp() >= targetTemp || glycolChiller.isOn()) {
			glycolHeater.switchOff();
		} else if (getGlycolTemp() <= targetTemp - GLYCOL_HEATER_START_OFFSET) {
			glycolHeater.switchOn();
		}
	}, 60 * 1000 / _simulationSpeed);
}

