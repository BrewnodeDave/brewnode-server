/*
 * Beerware License
 * ----------------
 * As long as you retain this notice, you can do whatever you want with 
 * this stuff. If we meet someday, and you think this stuff is worth it, 
 * you can buy me a beer in return.
 */

const fs = require('fs');
const brewdefs= require('./brewdefs.js');
const brewlog = require('./brewlog.js');
const brewfather = require('../../services/brewfather-service.js');
const temp = require('../../services/temp-service.js');

const FLOW_TIMEOUT_SECS = 2;
// Open-top stainless cylinder estimate; assumes 1 mm walls and excludes fittings.
const MASH_TUN_DIAMETER_M = 0.5;
const MASH_TUN_HEIGHT_M = 0.5;
const MASH_TUN_WALL_THICKNESS_M = 0.001;
const STAINLESS_STEEL_DENSITY_KG_M3 = 8000;
const PIPEWORK_MASS_KG = 1;
const MASH_TUN_MASS_KG = (
	Math.PI * MASH_TUN_DIAMETER_M * MASH_TUN_HEIGHT_M
	+ Math.PI * (MASH_TUN_DIAMETER_M / 2) ** 2
) * MASH_TUN_WALL_THICKNESS_M * STAINLESS_STEEL_DENSITY_KG_M3;

/**
 * Json Brew data
 * @desc JSON representation of a brew
 * @typedef {Object} jsonData
 * @property {string} brewname         	- Name to use in logs
 * @property {number} bottleLitres     	- Final botttling volume
 * @property {number} grainTempC  
 * @property {number} grainKg
 * @property {number} mashTempC
 * @property {string} sparge			- "batch" or "none"
 * @property {number} spargeTempC  		- Sparge water temperature.
 * @property {number} mashMins          - Duration of the mash
 * @property {number} boilMins          - Duration of the boil
 * @property {number} fermentTempC      - Temperature to maintain during fermentation
 * @property {number} fermentDays       - Duration of the fermentation
 */

const simOptions = {
	simulate		:!brewdefs.isRaspPi(),
	ambientTemp		:10,
	speedupFactor	:10,
	resetLog		:true //Clear out logs before starting
}

/**
* @desc Calculate the strike volume for a single infusion mash.
* @param {number} grainMass - Dry grain mass in Kg.
* @returns {number}  - Strike litres
*/
const strikeVolume = grainMass => grainMass * brewdefs.WATER_TO_GRIST + brewdefs.MASHTUN_LOSSES

/**
* @desc Calculate the strike temperature.
* @param {number} gristTemp - Dry grain temperature.
* @param {number} mashTemp - Desired mash temperature.
* @param {number} strikeVolume - Volume of water.
* @param {number} mashVolume - Grain mass in Kg.
* @returns {number} strikeTemp
*/
const strikeTemp = (gristTemp, mashTemp, strikeVolume, mashVolume) => {
    const grainHeatCapacityRatio = 0.4;
    const waterHeatCapacity = 4.186; // kJ/(kg*C)
	const stainlessSteelHeatCapacity = .502; // kJ/(kg*C)
	const mashTunTemp = gristTemp;
    const equipmentMass = MASH_TUN_MASS_KG + PIPEWORK_MASS_KG;
    const equipmentHeat = (equipmentMass * stainlessSteelHeatCapacity / (waterHeatCapacity * strikeVolume)) * (mashTemp - mashTunTemp);

	const R = (strikeVolume/mashVolume); //weight of water to grist
	const grainHeat = (grainHeatCapacityRatio/R) * (mashTemp - gristTemp);
    return mashTemp + grainHeat + equipmentHeat;
}

const BREW_ROOT = "./brews/";

/**
 * @param {string} filename
 * @param {any} speedupFactor
 */
async function readBrewfatherJSON(filename, speedupFactor){
	const jsonFilename = `${BREW_ROOT + filename}/${filename}.json`;
	const brewfather = JSON.parse(fs.readFileSync(jsonFilename).toString());

	let recipe;``
	if (brewfather._type === 'batch'){
		recipe = brewfather.recipe;
	} else if (brewfather._type === 'recipe'){
		recipe = brewfather;
	}else{
		console.log("Unknown file type=",brewfather._type)
		console.assert(false);
	}
	
	return recipe2Options(recipe, filename, speedupFactor);
}

/**
 * @param {number} speedupFactor
 */
async function getBrewfatherOptions(speedupFactor){
	console.log("readBrewfatherJSON");
	const recipe = await brewfather.currentRecipe();
	const filename = recipe.name;
	const options = await recipe2Options(recipe, filename, speedupFactor);
	return options;
}
	
/**
 * @param {{ name: any; data: { mashWaterAmount: any; strikeTemp: any; spargeWaterAmount: number; hltWaterAmount: any; }; mash: { steps: { tempC: number; mins:number}[]; }; boilTime: any; fermentation: { steps: { mins: any; tempC: number }[]; }; equipment: { whirlpoolTime: any; }; }} recipe
 * @param {any} filename
 * @param {number} speedupFactor
 */
async function recipe2Options(recipe, filename, speedupFactor){
	simOptions.speedupFactor = speedupFactor;

	const mashTemp = recipe.mash.steps[0].tempC;
	const gristTemp = await temp.getTemp("Temp Mash");
	if (!Number.isFinite(gristTemp) || gristTemp === 85){
		throw new Error(`Invalid current mash temperature for strike calculation: ${gristTemp}`);
	}

	if (!Array.isArray(recipe.fermentables)){
		throw new Error("Brewfather recipe is missing fermentables required for strike calculation");
	}
	const grainMass = recipe.fermentables.reduce((total, fermentable) => {
		if (!fermentable || String(fermentable.type).toLowerCase() !== "grain"){
			return total;
		}
		if (!Number.isFinite(fermentable.amount) || fermentable.amount <= 0){
			throw new Error(`Invalid grain amount in Brewfather recipe: ${fermentable.amount}`);
		}
		const unit = String(fermentable.unit || "kg").toLowerCase();
		const kgPerUnit = unit === "kg" ? 1
			: unit === "g" ? 0.001
			: unit === "lb" ? 0.45359237
			: unit === "oz" ? 0.028349523125
			: undefined;
		if (kgPerUnit === undefined) throw new Error(`Unsupported grain unit in Brewfather recipe: ${unit}`);
		return total + fermentable.amount * kgPerUnit;
	}, 0);
	if (grainMass <= 0){
		throw new Error("Brewfather recipe contains no grain fermentables for strike calculation");
	}
	const strikeWaterVolume = recipe.data.mashWaterAmount;
	if (!Number.isFinite(strikeWaterVolume) || strikeWaterVolume <= 0){
		throw new Error(`Invalid mash water amount for strike calculation: ${strikeWaterVolume}`);
	}
	if (!Number.isFinite(mashTemp)){
		throw new Error(`Invalid first mash-step temperature for strike calculation: ${mashTemp}`);
	}
	const calculatedStrikeTemp = strikeTemp(gristTemp, mashTemp, strikeWaterVolume, grainMass);

	let options = {
		filename,
		brewname: 		recipe.name,
		strikeLitres:	recipe.data.mashWaterAmount,
		strikeTemp:		calculatedStrikeTemp,
		sparge:			recipe.data.spargeWaterAmount > 0,
		spargeLitres:   recipe.data.hltWaterAmount,
		spargeTemp: 	recipe.data.strikeTemp,
		mashMins: 		recipe.mash.steps.reduce((/** @type {any} */ prev, {mins}) => prev + mins,0),
		boilMins: 		recipe.boilTime,
		fermentTempC: 	recipe.fermentation.steps[0].tempC,
		fermentDays:	recipe.fermentation.steps[0].mins,
		fermentSteps:	recipe.fermentation.steps,
		mashSteps:		recipe.mash.steps.map(({mins, tempC}) => ({
            mins:mins,
            temp:tempC
        })),
		flowTimeoutSecs:FLOW_TIMEOUT_SECS,
		flowReportSecs:	1,
		whirlpoolMins:	recipe.equipment.whirlpoolTime,
		valveSwitchDelay: 5000,
		numBrews:1
	};
	options.sim = simOptions;


	if (simOptions.simulate){
		options.boilMins 		= options.boilMins / simOptions.speedupFactor;
		options.mashMins 		= options.mashMins / simOptions.speedupFactor;
		options.whirlpoolMins 	= options.whirlpoolMins / simOptions.speedupFactor;
		options.fermentDays 	= options.fermentDays / simOptions.speedupFactor;
		options.flowTimeoutSecs	= options.flowTimeoutSecs / simOptions.speedupFactor;
		options.flowReportSecs	= options.flowReportSecs / simOptions.speedupFactor;
		options.valveSwitchDelay = options.valveSwitchDelay / simOptions.speedupFactor;
		options.mashSteps		= options.mashSteps.map((/** @type {{ mins: number; temp: any; }} */ step) => ({mins:step.mins / simOptions.speedupFactor ,temp:step.temp}));
	}

	options.mashTempC = mashTemp;

	return options;
}

module.exports = {
	/**
	 * @param {any} speedupFactor
	 */
	getBrewfatherOptions,

	//These are used only when there is no brew data from json or xml files.
	defaultOptions() {	
		let options = {
			ambientTemp:		10,
			flowTimeoutSecs:	FLOW_TIMEOUT_SECS,
			flowReportSecs:		1,
			whirlpoolMins:		5,
			boilMins: 			90,
			valveSwitchDelay: 	5000,
			sparge:				'batch',
			spargeLitres:		20
		}
		simOptions.speedupFactor = 10;
		
		options.sim = simOptions;

		if (simOptions.simulate){
			options.flowTimeoutSecs		= options.flowTimeoutSecs 	/ simOptions.speedupFactor;
			options.boilMins			= options.boilMins 			/ simOptions.speedupFactor;
			options.whirlpoolMins		= options.whirlpoolMins 	/ simOptions.speedupFactor;
			options.valveSwitchDelay	= options.valveSwitchDelay 	/ simOptions.speedupFactor;
			options.mashMins 			= options.mashMins 			/ simOptions.speedupFactor;
			options.fermentDays 		= options.fermentDays 		/ simOptions.speedupFactor;
		}

		return options;
	}
}
