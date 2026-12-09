/**
 * Comparar lo que escribe el cliente con lo que configuró la empresa, sin
 * tildes, mayúsculas ni signos. Vive en @crm/shared para que el simulador de
 * flujos del editor decida igual que el motor.
 */
export { fold, foldWords, containsLoosely, startsLoosely, equalsLoosely } from "@crm/shared";
