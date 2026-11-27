import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength, ValidateIf } from 'class-validator';
import type { Response } from 'express';
import { AccessService } from '../access/access.service';
import { Scope } from '../access/scope.decorator';
import { AuthenticatedUser, CurrentUser } from '../auth/current-user.decorator';
import { Can } from '../auth/can.decorator';
import { FINDING_STATUSES, SecurityService } from './security.service';

class ServiceDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  aliases?: string[];

  @IsOptional()
  @IsBoolean()
  isCore?: boolean;
}

class MappingDto {
  @IsUUID()
  serviceId!: string;

  @IsString()
  @MinLength(3)
  @MaxLength(200)
  repo!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  branch!: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(300)
  folder?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(200)
  imageTag?: string | null;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

class DiscoverDto {
  @IsString()
  @MinLength(3)
  @MaxLength(200)
  repo!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  branch!: string;
}

class TriageDto {
  @IsOptional()
  @IsIn(FINDING_STATUSES)
  status?: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  ownerId?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsDateString()
  dueDate?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(2000)
  note?: string | null;
}

class FindingsQuery {
  @IsOptional()
  @IsUUID()
  projectId?: string;

  @IsOptional()
  @IsIn(['OPEN', 'IN_PLAN', 'ACCEPTED_RISK', 'NOT_AFFECTED', 'FIXED', 'CLOSED', 'ALL'])
  status?: string;

  @IsOptional()
  @IsIn(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'])
  severity?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;
}

@ApiTags('security')
@Controller('security')
export class SecurityController {
  constructor(
    private readonly security: SecurityService,
    private readonly access: AccessService,
  ) {}

  @Get('status')
  @ApiOperation({ summary: 'What the SBOM scan is set up with, and the last daily run' })
  status() {
    return this.security.status();
  }

  @Get('overview')
  @ApiOperation({ summary: 'Open findings per project the person can see' })
  overview(@CurrentUser() user: AuthenticatedUser) {
    return this.security.overview(user.id);
  }

  @Get('findings')
  @ApiOperation({ summary: 'Findings, most urgent first. status defaults to the open ones; CLOSED or ALL for the rest' })
  findings(@CurrentUser() user: AuthenticatedUser, @Query() query: FindingsQuery) {
    return this.security.findings(user.id, query);
  }

  @Patch('findings/:id')
  @Can('estate:write', 'plan:decision', 'plan:assess')
  @ApiOperation({ summary: 'Triage a finding: status, owner, due date and note' })
  triage(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Body() body: TriageDto) {
    return this.security.triage(user.id, id, body);
  }

  @Get('vulnerabilities/:id')
  @ApiOperation({ summary: 'One CVE or advisory, with every project and service it is in' })
  vulnerability(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.security.vulnerability(user.id, id);
  }

  @Get('search')
  @ApiOperation({ summary: 'Search every project by CVE / GHSA id or package name (name@version)' })
  search(@CurrentUser() user: AuthenticatedUser, @Query('q') q = '') {
    return this.security.search(user.id, q);
  }

  @Get('alerts')
  @ApiOperation({ summary: 'The security alerts of the last 30 days, for the bell' })
  alerts(@CurrentUser() user: AuthenticatedUser) {
    return this.security.bell(user.id);
  }

  // Catalog

  @Get('services')
  @ApiOperation({ summary: 'The service catalog' })
  services() {
    return this.security.services();
  }

  @Post('services')
  @Can('integration:write')
  @ApiOperation({ summary: 'Add a service to the catalog' })
  addService(@Body() body: ServiceDto) {
    return this.security.saveService(null, body);
  }

  @Put('services/:id')
  @Can('integration:write')
  @ApiOperation({ summary: 'Rename a service or change its folder aliases' })
  saveService(@Param('id', ParseUUIDPipe) id: string, @Body() body: ServiceDto) {
    return this.security.saveService(id, body);
  }

  @Delete('services/:id')
  @Can('integration:write')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove a service that no project maps' })
  async removeService(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.security.removeService(id);
  }

  // Mapping per project

  @Get('projects/:id/mappings')
  @Scope('project')
  @ApiOperation({ summary: "A project's services: repository, branch, folder, last SBOM and findings" })
  mappings(@Param('id', ParseUUIDPipe) id: string) {
    return this.security.mappings(id);
  }

  @Put('projects/:id/mappings')
  @Can('integration:write')
  @Scope('project')
  @ApiOperation({ summary: 'Map a service to a repository, PROD branch and folder for a project' })
  saveMapping(@Param('id', ParseUUIDPipe) id: string, @Body() body: MappingDto) {
    return this.security.saveMapping(id, body);
  }

  @Delete('mappings/:id')
  @Can('integration:write')
  @HttpCode(204)
  @ApiOperation({ summary: 'Stop scanning one service of a project (its findings go too)' })
  async removeMapping(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.access.check(user.id, 'project', await this.security.projectOfMapping(id), 'EDIT');
    await this.security.removeMapping(id);
  }

  @Post('projects/:id/discover')
  @Can('integration:write')
  @Scope('project')
  @ApiOperation({ summary: 'Auto-discover: folders with a package.json, matched to the catalog' })
  discover(@Param('id', ParseUUIDPipe) id: string, @Body() body: DiscoverDto) {
    return this.security.discover(id, body.repo.trim(), body.branch.trim());
  }

  // Runs

  @Post('projects/:id/scan')
  @Can('integration:write', 'estate:write')
  @Scope('project')
  @ApiOperation({ summary: "Scan a project's services and check them for vulnerabilities now" })
  scanProject(@Param('id', ParseUUIDPipe) id: string) {
    return this.security.runProject(id);
  }

  @Post('scan')
  @Can('integration:write')
  @ApiOperation({ summary: 'Run the daily scan of every project now (force=true reads unchanged commits again)' })
  scanAll(@Query('force') force?: string) {
    return this.security.runAll(force === 'true');
  }

  // Packages and CycloneDX

  @Get('mappings/:id/packages')
  @ApiOperation({ summary: "The packages in a service's latest SBOM" })
  async packages(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Query('q') q?: string) {
    await this.access.check(user.id, 'project', await this.security.projectOfMapping(id), 'VIEW');
    return this.security.packages(id, q);
  }

  @Get('mappings/:id/cyclonedx')
  @ApiOperation({ summary: "Download a service's latest SBOM as CycloneDX JSON" })
  async serviceBom(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    await this.access.check(user.id, 'project', await this.security.projectOfMapping(id), 'VIEW');
    const { file, bom } = await this.security.serviceBom(id);
    res.setHeader('Content-Type', 'application/vnd.cyclonedx+json');
    res.setHeader('Content-Disposition', `attachment; filename="${file}"`);
    return bom;
  }

  @Get('projects/:id/cyclonedx')
  @Scope('project')
  @ApiOperation({ summary: "Download one CycloneDX SBOM for all of a project's services" })
  async projectBom(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const { file, bom } = await this.security.projectBom(id);
    res.setHeader('Content-Type', 'application/vnd.cyclonedx+json');
    res.setHeader('Content-Disposition', `attachment; filename="${file}"`);
    return bom;
  }
}
